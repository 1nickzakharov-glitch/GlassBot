#!/usr/bin/env node
import { wristServer } from "./wrist.ts";
// GlassBot entry point: `node src/daemon/index.ts` (or `npm start`).
// Starts the local runtime, bundles the UI and opens it in the default browser.
import { spawn } from "node:child_process";
import { unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { emit } from "./bus.ts";
import { stopAll } from "./engine/engine.ts";
import { paths, ensureDataDir, setDataDir } from "./paths.ts";
import { detectProviders, registerProviders } from "./providers/index.ts";
import type { Provider } from "./providers/types.ts";
import { ClaudeCodeProvider } from "./providers/claude-code.ts";
import { CodexProvider } from "./providers/codex.ts";
import { GeminiCliProvider } from "./providers/gemini.ts";
import { MockProvider } from "./providers/mock.ts";
import { createCompatProviders } from "./providers/openai-compatible.ts";
import { loadSkills } from "./skills/registry.ts";
import { SEED_VERSION, loadAgents, seedAgents, listAgents, updateAgent } from "./store/agents.ts";
import { loadConfig, saveConfig } from "./store/config.ts";
import { flushSessions, loadSessions } from "./store/sessions.ts";
import { readJsonSync, writeJsonSync } from "./store/json.ts";
import { startScheduler } from "./routines/scheduler.ts";
import { loadLedger } from "./store/usage.ts";
import { freePort, startServer } from "./server.ts";
import { buildUi } from "./ui-build.ts";
import { APP_VERSION } from "./api.ts";

interface Flags {
  port?: number;
  dataDir?: string;
  dev: boolean;
  open: boolean;
  mock: boolean;
  version: boolean;
}

function parseFlags(argv: string[]): Flags {
  const f: Flags = { dev: false, open: true, mock: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--dev") f.dev = true;
    else if (a === "--no-open") f.open = false;
    else if (a === "--mock") f.mock = true;
    else if (a === "--version" || a === "-v") f.version = true;
    else if (a.startsWith("--port=")) f.port = Number(a.slice(7));
    else if (a === "--port") f.port = Number(argv[++i]);
    else if (a.startsWith("--data-dir=")) f.dataDir = a.slice(11);
    else if (a === "--data-dir") f.dataDir = argv[++i];
  }
  return f;
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
  try {
    spawn(cmd, [url], { detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
  } catch { /* the URL is printed below anyway */ }
}

interface RunFile {
  pid: number;
  port: number;
}

async function reopenInstance(open: boolean): Promise<boolean> {
  const running = readJsonSync<RunFile | null>(paths.run(), null);
  if (!running || !Number.isInteger(running.pid) || !validPort(running.port)) return false;
  const url = `http://127.0.0.1:${running.port}`;
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(750) });
    const health = (await res.json()) as { app?: string; pid?: number };
    if (!res.ok || health.app !== "glasshouse" || health.pid !== running.pid) return false;
  } catch {
    return false;
  }
  console.log(`GlassBot уже запущен: ${url}`);
  if (open) openBrowser(url);
  return true;
}

function validPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

async function lockDataDirectory(open: boolean): Promise<(() => Promise<void>) | undefined> {
  if (await reopenInstance(open)) return;
  const root = resolve(ensureDataDir());
  for (let attempt = 0; attempt < 36; attempt++) {
    try {
      const release = await lockfile.lock(root, {
        lockfilePath: paths.run() + ".lock",
        onCompromised: (err) => {
          console.error("[glasshouse] потеряна блокировка папки данных", err);
          process.exit(1);
        },
      });
      return release;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ELOCKED") throw err;
      if (await reopenInstance(open)) return;
      await delay(300);
    }
  }
  throw new Error(`Папка данных занята: ${root}. Дождитесь завершения предыдущего запуска и повторите команду.`);
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.version) { console.log(APP_VERSION); return; }
  const watchLab = process.argv.slice(2).includes("--watch-local");
  if (watchLab && (flags.dataDir || flags.mock)) throw Error("Use a dedicated local Watch profile");
  if (watchLab) setDataDir(resolve(homedir(), "Library/Application Support/GlassBot/WatchLocal"));
  else if (flags.dataDir) setDataDir(flags.dataDir);
  if (!process.features.typescript) {
    console.error("GlassBot needs Node.js 22.18+ (native TypeScript). Current: " + process.version);
    process.exit(1);
  }

  if (flags.port !== undefined && !validPort(flags.port)) throw new Error("Порт должен быть целым числом от 1 до 65535");
  const releaseDataDirectory = await lockDataDirectory(flags.open);
  if (!releaseDataDirectory) return;
  const config = loadConfig();
  if (flags.mock) config.settings.defaultProviderId = "mock";
  const preferred = flags.port ?? (validPort(config.port) ? config.port : 4317);
  loadAgents();
  if (config.seedVersion < SEED_VERSION) {
    seedAgents(watchLab ? "ru" : undefined);
    if (watchLab && !config.seedVersion) {
      config.settings = { ...config.settings, language: "ru", theme: "light",
        defaultProviderId: "ollama", defaultModel: "qwen2.5:1.5b" };
      config.onboardingDone = true;
      for (const a of listAgents()) updateAgent(a.id, {
        providerId: "ollama", model: "qwen2.5:1.5b", accessMode: "chat",
        persona: a.persona + " Отвечай по-русски, кратко, в 1–3 предложениях для экрана часов.",
        permissions: { files: "deny", exec: "deny", browser: "deny", web: "deny" }
      });
    }
    config.seedVersion = SEED_VERSION;
    saveConfig();
  }
  await loadSessions();
  loadSkills();
  loadLedger();

  const desktop = watchLab && process.argv.includes("--desktop");
  const providers: Provider[] = watchLab && !desktop
    ? createCompatProviders().filter(p => p.def.id === "ollama")
    : flags.mock
    ? [new MockProvider()]
    : [...createCompatProviders(), new ClaudeCodeProvider(), new CodexProvider(), new GeminiCliProvider()];
  registerProviders(providers);
  // Do not invoke unrelated subscription CLIs or cloud endpoints on Mac startup.
  const enabled = new Set(["ollama", config.settings.defaultProviderId]);
  for (const a of listAgents()) {
    if (a.providerId) enabled.add(a.providerId);
    if (a.helper?.providerId) enabled.add(a.helper.providerId);
    if (a.fallback?.providerId) enabled.add(a.fallback.providerId);
  }

  const ui = await buildUi({ dev: flags.dev, onChange: flags.dev ? () => emit({ type: "ui.reload" }) : undefined });
  let port = await freePort(preferred);
  const serve = () => startServer({ port, ui, dev: flags.dev });
  const server = await serve().catch(async (err) => {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    port = await freePort(port);
    return serve();
  });
  writeJsonSync(paths.run(), { pid: process.pid, port, url: server.url, startedAt: Date.now() });

  console.log(`\n  GlassBot · ${APP_VERSION}\n  ${server.url}\n  данные: ${paths.root()}\n  режим: ${flags.dev ? "dev" : "production"}${flags.mock ? " + тестовая модель" : ""}\n`);

  // Detection talks to CLIs and the network: never block the first paint on it.
  detectProviders(true, desktop ? enabled : undefined).catch((err) => console.error("[providers] detection failed", err));
  const scheduler = startScheduler();
  const printPairing = !(watchLab && process.env.GLASSBOT_NATIVE_PAIRING === "1");
  const wrist = process.env.GLASSBOT_WATCH_IP ? wristServer(process.env.GLASSBOT_WATCH_IP, process.env.GLASSBOT_WATCH_AGENT, 4319, printPairing, process.env.GLASSBOT_WATCH_AGENTS, !watchLab && process.env.GLASSBOT_PHONE_UI === "1") : undefined;
  if (flags.open) openBrowser(server.url);

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log(`\n[glasshouse] ${signal} — останавливаю прогоны и сервер`);
    scheduler.pauseTimer();
    wrist?.close();
    const closingServer = server.close();
    await Promise.race([stopAll(), delay(5000)]);
    scheduler.close();
    await closingServer;
    await flushSessions();
    await ui.stop().catch(() => undefined);
    try { unlinkSync(paths.run()); } catch { /* absent */ }
    await releaseDataDirectory().catch(() => undefined);
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => void shutdown(signal).catch((err) => {
      console.error("[glasshouse] shutdown failed", err);
      process.exit(1);
    }));
  }
  process.on("uncaughtException", (err) => console.error("[glasshouse] uncaught", err));
  process.on("unhandledRejection", (err) => console.error("[glasshouse] unhandled rejection", err));
}

void main().catch((err: unknown) => {
  console.error(`GlassBot: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
