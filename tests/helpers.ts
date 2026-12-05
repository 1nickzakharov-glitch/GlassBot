// Shared plumbing for the daemon test suite. Not a test file: the runner only picks up `*.test.ts`.
// Everything here is offline: temp data dirs, the file secret store, an in-process HTTP client.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureDataDir, setDataDir } from "../src/daemon/paths.ts";
import { detectProviders, registerProviders } from "../src/daemon/providers/index.ts";
import { MockProvider } from "../src/daemon/providers/mock.ts";
import { createCompatProviders } from "../src/daemon/providers/openai-compatible.ts";
import type { Provider } from "../src/daemon/providers/types.ts";
import { setSecretStoreForTests } from "../src/daemon/secrets.ts";
import { loadSkills } from "../src/daemon/skills/registry.ts";
import { loadAgents, seedAgents } from "../src/daemon/store/agents.ts";
import { loadConfig, updateSettings } from "../src/daemon/store/config.ts";
import { loadSessions } from "../src/daemon/store/sessions.ts";
import { loadLedger } from "../src/daemon/store/usage.ts";

export const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `cond` every 10 ms until it holds; rejects with a clear message after `timeoutMs`. */
export async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 8000, label = "condition"): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
    await sleep(10);
  }
}

export async function makeTmpDir(prefix = "gh-test-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/** Deletes a temp data dir; a late async store write can outrun the first pass on macOS, so retry briefly. */
export async function removeDir(dir: string | undefined): Promise<void> {
  if (!dir) return;
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOTEMPTY" || attempt >= 5) throw err;
      await sleep(50);
    }
  }
}

/**
 * Points the daemon at a fresh temp data dir and loads every store, in the order the real entry
 * point (src/daemon/index.ts) does. Returns the dir so tests can clean it up in `after`.
 */
export async function bootDaemon(): Promise<string> {
  const dir = await makeTmpDir();
  setDataDir(dir);
  ensureDataDir();
  // never the macOS Keychain: keys go to <data>/secrets.json
  setSecretStoreForTests("file");
  loadConfig();
  loadAgents();
  seedAgents();
  await loadSessions();
  loadSkills();
  loadLedger();
  return dir;
}

/** Registers engines and asks each for its status. */
export async function useProviders(list: Provider[]): Promise<void> {
  registerProviders(list);
  await detectProviders(true);
}

/**
 * The offline set: the mock model plus every OpenAI-compatible provider. The compat providers
 * have no key here, so `detect()` returns before touching the network; the local ones (Ollama,
 * LM Studio) only probe 127.0.0.1 and fail fast when nothing listens.
 */
export async function registerOfflineProviders(mock: MockProvider = new MockProvider()): Promise<MockProvider> {
  await useProviders([mock, ...createCompatProviders()]);
  updateSettings({ defaultProviderId: "mock" });
  return mock;
}

/** Reads a provider's generator to the end. */
export async function drain<T, R>(gen: AsyncGenerator<T, R, void>): Promise<{ events: T[]; result: R }> {
  const events: T[] = [];
  for (;;) {
    const next = await gen.next();
    if (next.done) return { events, result: next.value };
    events.push(next.value);
  }
}

/* ── child processes (a fresh module instance of the singletons) ── */

/** Absolute file URL of a project file, for `import` inside a spawned child. */
export function tsUrl(relative: string): string {
  return pathToFileURL(join(PROJECT_ROOT, relative)).href;
}

/** Runs `node --input-type=module -e <src>` and captures its output. */
export function runNode(src: string, env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", src], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/* ── HTTP client (node:http, so tests control Host / Origin / Content-Type exactly) ── */

export interface HttpOptions {
  headers?: Record<string, string>;
  body?: string | null;
}

export interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: unknown;
}

export function http(port: number, method: string, path: string, opts: HttpOptions = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: opts.headers ?? {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export const JSON_HEADERS: Record<string, string> = { "content-type": "application/json", "x-glasshouse-request": "1" };

/** A state-changing API call the way the UI makes it: JSON + the custom request header. */
export function api<T = unknown>(port: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: T }> {
  return http(port, method, path, { headers: { ...JSON_HEADERS, ...headers }, body: body === undefined ? "" : JSON.stringify(body) }).then((r) => ({
    status: r.status,
    headers: r.headers,
    body: r.json as T,
  }));
}

/** Reads only the first bytes of a streaming response, then drops the connection. */
export function firstChunk(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; contentType: string; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path, headers }, (res) => {
      res.once("data", (chunk: Buffer) => {
        const out = { status: res.statusCode ?? 0, contentType: String(res.headers["content-type"] ?? ""), text: chunk.toString("utf8") };
        req.destroy();
        resolve(out);
      });
      res.once("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}
