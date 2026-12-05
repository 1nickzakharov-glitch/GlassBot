// Spawning official CLIs (Claude Code, Codex, Gemini) safely: PATH discovery, process-group kill,
// web streams for stdout, stderr kept for diagnostics. Never reads their credential files.
import { execFileSync, spawn, type ChildProcessByStdio, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

const EXTRA_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".local/bin"),
  join(homedir(), ".cargo/bin"),
  join(homedir(), ".npm-global/bin"),
];

let shellPath: string[] | null = null;

/** When launched from the Dock the PATH is tiny; ask the user's login shell once for the real one. */
function loginShellPath(): string[] {
  if (shellPath) return shellPath;
  shellPath = [];
  const shell = (process.env.SHELL || "/bin/zsh").split("/").pop() || "zsh";
  try {
    const out = execFileSync(shell, ["-ilc", 'printf %s "$PATH"'], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, HOME: homedir() },
    });
    shellPath = out.split(":").filter(Boolean);
  } catch { /* keep the built-in list */ }
  return shellPath;
}

export function findBinary(name: string): string | null {
  const dirs = [...(process.env.PATH ?? "").split(":"), ...EXTRA_PATH];
  for (const d of dirs) {
    if (!d) continue;
    const p = join(d, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch { /* not here */ }
  }
  for (const d of loginShellPath()) {
    const p = join(d, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch { /* not here */ }
  }
  return null;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Short-lived call (`--version`, login status). Never used for model prompts. */
export function runCli(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<CliResult> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ code: -1, stdout: "", stderr: err instanceof Error ? err.message : String(err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout.slice(-16_000), stderr: stderr.slice(-4000) });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-2);
    }, opts.timeoutMs ?? 4000);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => { stderr += String(err); finish(-1); });
    child.on("close", (code) => finish(code ?? -1));
  });
}

/** A long-lived engine process. Killed as a whole process group so shell children do not survive us. */
export class CliSession {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<{ code: number; signal: NodeJS.Signals | null }>;
  #stderr = "";
  #closed = false;

  constructor(bin: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    this.child = spawn(bin, args, {
      cwd: opts.cwd,
      env: { ...process.env, NO_COLOR: "1", ...(opts.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    }) as unknown as ChildProcessWithoutNullStreams;
    this.child.stderr?.on("data", (d) => { this.#stderr += d; if (this.#stderr.length > 12_000) this.#stderr = this.#stderr.slice(-8000); });
    this.exited = new Promise((resolve) => {
      this.child.on("error", () => resolve({ code: -1, signal: null }));
      this.child.on("close", (code, signal) => resolve({ code: code ?? -1, signal }));
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get stdout(): ReadableStream<Uint8Array> {
    return Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>;
  }

  get stderrTail(): string {
    return this.#stderr;
  }

  write(line: string): void {
    if (this.#closed || !this.child.stdin.writable) return;
    this.child.stdin.write(line.endsWith("\n") ? line : line + "\n");
  }

  closeStdin(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.child.stdin.end();
  }

  /** SIGTERM to the process group, SIGKILL if it is still alive after a grace period. */
  kill(): void {
    this.closeStdin();
    const pid = this.child.pid;
    const target = pid && process.platform !== "win32" ? -pid : this.child;
    try {
      if (typeof target === "number") process.kill(target, "SIGTERM");
      else target.kill("SIGTERM");
    } catch { /* already gone */ }
    setTimeout(() => {
      try {
        if (typeof target === "number") process.kill(target, "SIGKILL");
        else target.kill("SIGKILL");
      } catch { /* already gone */ }
    }, 4000).unref?.();
  }
}

/** Human-readable reason a CLI produced no usable output. */
export function describeCliFailure(stderr: string, code: number | null, signal: string | null): string {
  const tail = stderr.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim().slice(-300);
  if (signal === "SIGTERM" || signal === "SIGKILL") return "Процесс остановлен";
  if (/not logged in|not authenticated|invalid api key|unauthorized|401/i.test(stderr)) return "CLI не выполнен вход. Запустите его в терминале и войдите.";
  if (/IneligibleTierError|no longer supported/i.test(stderr)) return "Google больше не поддерживает этот клиент для вашего тарифа.";
  if (code === null || code === -1) return tail ? `Не удалось запустить: ${tail}` : "Не удалось запустить процесс";
  return tail ? `CLI завершился с кодом ${code}: ${tail}` : `CLI завершился с кодом ${code}`;
}
