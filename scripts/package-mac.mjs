import { build } from "esbuild";
import { buildUi } from "../src/daemon/ui-build.ts";
import { cp, mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const root = fileURLToPath(new URL("../", import.meta.url));
const [sourceArg, destinationArg, ...extra] = process.argv.slice(2);
if (!sourceArg || !destinationArg || extra.length) throw Error("Usage: node scripts/package-mac.mjs /path/to/GlassBotMac.app /path/to/new/GlassBot.app");
const source = resolve(sourceArg), destination = resolve(destinationArg);
if (!source.endsWith(".app") || !destination.endsWith(".app") || !(await stat(source)).isDirectory()) throw Error("Source and destination must be app bundles");
if (existsSync(destination)) throw Error("Destination already exists; refusing to overwrite it");
if (destination.startsWith(source + "/")) throw Error("Destination cannot be inside source");
await mkdir(dirname(destination), { recursive: true });
await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
const resources = join(destination, "Contents/Resources");
const runtime = join(resources, "Runtime");
await mkdir(join(runtime, "src/ui"), { recursive: true });
await mkdir(join(runtime, "dist"), { recursive: true });
await cp(join(root, "package.json"), join(runtime, "package.json"));
for (const file of ["brand.webp", "favicon.svg", "index.html"]) await cp(join(root, "src/ui", file), join(runtime, "src/ui", file));
const ui = await buildUi({ dev: false });
let bundle;
try { bundle = ui.get(); } finally { await ui.stop(); }
const encoded = data => Buffer.from(data).toString("base64");
const replacement = `const decode = s => Buffer.from(s, "base64");\nconst bundle = { js: decode(${JSON.stringify(encoded(bundle.js))}), css: decode(${JSON.stringify(encoded(bundle.css))}), jsName: ${JSON.stringify(bundle.jsName)}, cssName: ${JSON.stringify(bundle.cssName)}, version: 1, chunks: new Map(${JSON.stringify([...bundle.chunks].map(([name, bytes]) => [name, encoded(bytes)]))}.map(([name, data]) => [name, decode(data)])) };\nexport async function buildUi() { return { get: () => bundle, stop: async () => {} }; }`;
await build({
  absWorkingDir: root, entryPoints: ["src/daemon/index.ts"], outfile: join(runtime, "dist/daemon.mjs"),
  bundle: true, platform: "node", format: "esm", target: "node22", legalComments: "eof",
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  plugins: [{ name: "prebuilt-ui", setup(b) {
    b.onResolve({ filter: /(?:^|\/)ui-build\.ts$/ }, args => ({ path: args.path, namespace: "prebuilt-ui" }));
    b.onLoad({ filter: /.*/, namespace: "prebuilt-ui" }, () => ({ contents: replacement, loader: "js" }));
  } }],
});
const scratch = await mkdtemp(join(tmpdir(), "glassbot-icon-"));
const iconset = join(scratch, "GlassBot.iconset");
await mkdir(iconset);
const icon = join(root, "apple/Shared/Assets.xcassets/AppIcon.appiconset/GlassBot.png");
for (const [size, scale] of [[16,1],[16,2],[32,1],[32,2],[128,1],[128,2],[256,1],[256,2],[512,1],[512,2]]) {
  const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
  execFileSync("sips", ["-z", String(size * scale), String(size * scale), icon, "--out", join(iconset, name)], { stdio: "ignore" });
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(resources, "GlassBot.icns")]);
const plist = join(destination, "Contents/Info.plist");
for (const [key, value] of [["CFBundleDisplayName", "GlassBot"], ["CFBundleName", "GlassBot"], ["CFBundleIdentifier", "dev.glassbot.mac"], ["CFBundleIconFile", "GlassBot"], ["NSLocalNetworkUsageDescription", "GlassBot connects to your devices on the local network."]]) {
  try { execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plist], { stdio: "ignore" }); }
  catch { execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${value}`, plist]); }
}
execFileSync("codesign", ["--force", "--deep", "--sign", "-", destination], { stdio: "inherit" });
console.log(`Packaged ${destination}\nIcon working files: ${scratch}`);
