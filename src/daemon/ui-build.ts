// The UI and its lazy chunks are bundled in-process by esbuild.
// In dev mode a watcher rebuilds on every change and the page reloads through the event stream.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { projectRoot } from "./project.ts";

export interface UiBundle {
  js: Buffer;
  css: Buffer;
  jsName: string;
  cssName: string;
  version: number;
  chunks: ReadonlyMap<string, Buffer>;
}

export interface UiBuilder {
  get(): UiBundle;
  stop(): Promise<void>;
}

const ENTRY = fileURLToPath(new URL("src/ui/main.tsx", projectRoot));

export async function buildUi(opts: { dev: boolean; onChange?: (b: UiBundle) => void }): Promise<UiBuilder> {
  let bundle: UiBundle = { js: Buffer.alloc(0), css: Buffer.alloc(0), jsName: "app.js", cssName: "app.css", version: 0, chunks: new Map() };
  const collect = (result: esbuild.BuildResult): void => {
    const files = result.outputFiles ?? [];
    const js = files.find((f) => basename(f.path) === "app.js");
    const css = files.find((f) => basename(f.path) === "app.css");
    const hash = (b: Buffer): string => createHash("sha256").update(b).digest("hex").slice(0, 10);
    const jsBuf = Buffer.from(js?.contents ?? Buffer.alloc(0));
    const cssBuf = Buffer.from(css?.contents ?? Buffer.alloc(0));
    bundle = {
      js: jsBuf,
      css: cssBuf,
      jsName: `app.${hash(jsBuf)}.js`,
      cssName: `app.${hash(cssBuf)}.css`,
      version: bundle.version + 1,
      chunks: new Map(files.filter((f) => f !== js && f !== css).map((f) => [basename(f.path), Buffer.from(f.contents)])),
    };
  };

  const ctx = await esbuild.context({
    entryPoints: { app: ENTRY },
    splitting: true,
    chunkNames: "chunk-[hash]",
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["chrome120", "safari17", "firefox120"],
    jsx: "automatic",
    jsxImportSource: "preact",
    outdir: "memory://glasshouse",
    write: false,
    sourcemap: opts.dev ? "inline" : false,
    minify: !opts.dev,
    legalComments: "eof",
    define: { "process.env.NODE_ENV": opts.dev ? '"development"' : '"production"' },
    logLevel: "silent",
    plugins: [{
      name: "glasshouse-memory",
      setup(build): void {
        build.onEnd((result) => {
          if (result.errors.length) {
            for (const e of result.errors) console.error(`[ui] ${e.text} (${e.location?.file}:${e.location?.line})`);
            return;
          }
          collect(result);
          opts.onChange?.(bundle);
        });
      },
    }],
  });

  await ctx.rebuild();
  if (opts.dev) await ctx.watch();
  return {
    get: () => bundle,
    stop: () => ctx.dispose(),
  };
}
