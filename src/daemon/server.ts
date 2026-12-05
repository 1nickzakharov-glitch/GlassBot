// HTTP server: the UI (bundled in memory), the JSON API, the event stream and a separate origin for artifacts.
// Listens on 127.0.0.1 only. State-changing requests must carry our custom header, which a foreign
// page cannot add without a CORS preflight we never answer (CSRF / DNS-rebinding defence).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RunEvent } from "../shared/types.ts";
import { APP_VERSION, createApi, toHttpError, type AppState } from "./api.ts";
import { eventsAfter, onEvent, currentSeq, type SeqEvent } from "./bus.ts";
import { HttpError } from "./router.ts";
import { paths } from "./paths.ts";
import { projectRoot } from "./project.ts";
import type { UiBuilder } from "./ui-build.ts";

const MARKUP = fileURLToPath(new URL("src/ui/index.html", projectRoot));
const BRAND_ASSETS = {
  "/favicon.svg": { url: new URL("src/ui/favicon.svg", projectRoot), type: "image/svg+xml" },
  "/brand.webp": { url: new URL("src/ui/brand.webp", projectRoot), type: "image/webp" },
};
/** Runs before first paint and applies the saved theme and language, so the page never flashes. */
const BOOT_SCRIPT = 'try{var t=localStorage.getItem("glasshouse.theme")||"system";var d=t==="dark"||t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.dataset.theme=d?"dark":"light";var l=localStorage.getItem("glasshouse.lang");document.documentElement.lang=l||((navigator.language||"en").toLowerCase().startsWith("ru")?"ru":"en");}catch(e){}';
const REQUEST_HEADER = "x-glasshouse-request";
const MAX_BODY = 32 * 1024 * 1024;

const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface ServerOptions {
  port: number;
  ui: UiBuilder;
  /** dev mode: no caching, the page reloads on rebuild */
  dev: boolean;
}

export interface RunningServer {
  port: number;
  artifactPort: number;
  url: string;
  artifactOrigin: string;
  close(): Promise<void>;
}

function csp(artifactOrigin: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    `frame-src 'self' ${artifactOrigin} blob:`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function securityHeaders(cspValue: string, extra: Record<string, string | number> = {}): Record<string, string | number> {
  return {
    "Content-Security-Policy": cspValue,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    ...extra,
  };
}

function sendJson(res: ServerResponse, cspValue: string, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, securityHeaders(cspValue, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  }));
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > MAX_BODY) throw new HttpError(413, "Слишком большой запрос", "payload-too-large");
    chunks.push(b);
  }
  if (!chunks.length) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Некорректный JSON", "bad-request");
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

async function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

/** First free port at or after `preferred`. */
export async function freePort(preferred: number): Promise<number> {
  for (let port = preferred; port < preferred + 60 && port <= 65535; port++) {
    if (await canListen(port)) return port;
  }
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** Artifacts (model-generated HTML) get their own port, so their scripts can never reach the app origin. */
function createArtifactServer(cspValue: string): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const m = /^\/a\/([a-z0-9_-]+)\.html$/.exec(url.pathname);
    const file = m ? paths.artifact(m[1]!) : null;
    if (req.method !== "GET" || !file || !existsSync(file)) {
      res.writeHead(404, securityHeaders(cspValue, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }));
      res.end("not found");
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, securityHeaders(cspValue, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": body.length,
      // the artifact runs in a sandboxed iframe; its own page may use scripts freely
      "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-modals allow-popups",
    }));
    res.end(body);
  });
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const artifactPort = await freePort(opts.port + 1);
  const artifactOrigin = `http://127.0.0.1:${artifactPort}`;
  const cspValue = csp(artifactOrigin);
  const api = createApi({ artifactOrigin } satisfies AppState);
  const artifactServer = createArtifactServer(cspValue);
  await listen(artifactServer, artifactPort);

  let closing = false;
  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);
  const server = createServer(async (req, res) => {
    const host = req.headers.host ?? "";
    if (!allowedHosts.has(host)) {
      sendJson(res, cspValue, 403, { error: { code: "forbidden", message: "Unknown Host" } });
      return;
    }
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", `http://${host}`);
    const stateChanging = method !== "GET" && method !== "HEAD";
    try {
      if (url.pathname === "/" || url.pathname === "/index.html") {
        const bundle = opts.ui.get();
        const body = Buffer.from(
          readFileSync(MARKUP, "utf8")
            .replace("__APP_VERSION__", APP_VERSION)
            .replace("__CSS__", `/assets/${bundle.cssName}`)
            .replace("__JS__", `/assets/${bundle.jsName}`),
          "utf8",
        );
        res.writeHead(200, securityHeaders(cspValue, { "Content-Type": MIME[".html"]!, "Cache-Control": "no-store", "Content-Length": body.length }));
        res.end(body);
        return;
      }
      if (url.pathname === "/boot.js") {
        res.writeHead(200, securityHeaders(cspValue, { "Content-Type": MIME[".js"]!, "Cache-Control": "no-cache", "Content-Length": Buffer.byteLength(BOOT_SCRIPT) }));
        res.end(method === "HEAD" ? undefined : BOOT_SCRIPT);
        return;
      }
      if (Object.hasOwn(BRAND_ASSETS, url.pathname) && !stateChanging) {
        const brand = BRAND_ASSETS[url.pathname as keyof typeof BRAND_ASSETS];
        if (!existsSync(brand.url)) { res.writeHead(204); res.end(); return; }
        const body = readFileSync(brand.url);
        res.writeHead(200, securityHeaders(cspValue, { "Content-Type": brand.type, "Cache-Control": "max-age=86400", "Content-Length": body.length }));
        res.end(method === "HEAD" ? undefined : body);
        return;
      }
      const asset = /^\/assets\/([a-z0-9.-]+)$/i.exec(url.pathname);
      if (asset && !stateChanging) {
        const bundle = opts.ui.get();
        const name = asset[1]!;
        const body = name === bundle.jsName ? bundle.js : name === bundle.cssName ? bundle.css : bundle.chunks.get(name);
        if (!body) { res.writeHead(404); res.end(); return; }
        const mime = name.endsWith(".css") ? MIME[".css"]! : MIME[".js"]!;
        res.writeHead(200, securityHeaders(cspValue, {
          "Content-Type": mime,
          "Cache-Control": opts.dev ? "no-cache" : "public, max-age=31536000, immutable",
          "Content-Length": body.length,
        }));
        res.end(method === "HEAD" ? undefined : body);
        return;
      }
      if (url.pathname === "/api/events" && method === "GET") {
        if (!req.headers.accept?.includes("text/event-stream")) {
          sendJson(res, cspValue, 406, { error: { code: "unsupported", message: "Expected text/event-stream" } });
          return;
        }
        const since = Number(req.headers["last-event-id"] ?? url.searchParams.get("since") ?? currentSeq());
        res.writeHead(200, securityHeaders(cspValue, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        }));
        res.write(": connected\n\n");
        const write = (e: SeqEvent): void => {
          if (res.writableEnded || res.destroyed) return;
          res.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        };
        for (const e of eventsAfter(Number.isFinite(since) ? since : currentSeq())) write(e);
        const off = onEvent(write);
        const heartbeat = setInterval(() => { if (!res.destroyed) res.write(": ping\n\n"); }, 25_000);
        req.on("close", () => { off(); clearInterval(heartbeat); res.end(); });
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        // defence in depth behind the custom header: only our own origin, and JSON only
        const origin = req.headers.origin;
        if (stateChanging && (req.headers[REQUEST_HEADER] !== "1" || (origin !== undefined && origin !== `http://${host}`))) {
          sendJson(res, cspValue, 403, { error: { code: "forbidden", message: "Forbidden" } });
          return;
        }
        if (stateChanging && !url.pathname.startsWith("/api/providers/") && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "") && method !== "DELETE") {
          sendJson(res, cspValue, 415, { error: { code: "unsupported-media-type", message: "Expected application/json" } });
          return;
        }
        const match = api.match(method, url.pathname);
        if (!match) { sendJson(res, cspValue, 404, { error: { code: "not-found", message: "Нет такого метода API" } }); return; }
        const body = stateChanging ? await readBody(req) : undefined;
        if (closing) {
          res.destroy();
          return;
        }
        const result = await match.handler({ req, res, url, params: match.params, query: url.searchParams, body });
        if (!res.writableEnded) sendJson(res, cspValue, 200, result ?? { ok: true });
        return;
      }
      sendJson(res, cspValue, 404, { error: { code: "not-found", message: "Не найдено" } });
    } catch (err) {
      const http = toHttpError(err);
      if (http.status >= 500) console.error("[server]", err);
      if (!res.headersSent) sendJson(res, cspValue, http.status, { error: { code: http.code, message: http.message } });
      else res.end();
    }
  });
  try {
    await listen(server, opts.port);
  } catch (err) {
    await close(artifactServer);
    throw err;
  }

  return {
    port: opts.port,
    artifactPort,
    url: `http://127.0.0.1:${opts.port}`,
    artifactOrigin,
    close: async () => {
      closing = true;
      await Promise.all([close(server), close(artifactServer)]);
    },
  };
}

export type { AppState, RunEvent };
