// Where GlassBot keeps its data. Everything is user-readable and deletable: no hidden copies.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

let override: string | null = null;

/** Test hook / `--data-dir`. Must be called before anything touches the disk. */
export function setDataDir(dir: string | null): void {
  override = dir;
}

export function dataDir(): string {
  return override ?? process.env.GLASSHOUSE_HOME ?? join(homedir(), ".glasshouse");
}

export function ensureDataDir(): string {
  const root = dataDir();
  for (const sub of ["", "agents", "sessions", "skills", "workspace", "artifacts", "tmp"]) {
    const p = sub ? join(root, sub) : root;
    if (!existsSync(p)) mkdirSync(p, { recursive: true, mode: 0o700 });
  }
  return root;
}

export const paths = {
  root: dataDir,
  config: () => join(dataDir(), "config.json"),
  agents: () => join(dataDir(), "agents"),
  agent: (id: string) => join(dataDir(), "agents", `${id}.json`),
  sessions: () => join(dataDir(), "sessions"),
  session: (id: string) => join(dataDir(), "sessions", `${id}.jsonl`),
  skills: () => join(dataDir(), "skills"),
  secretsFile: () => join(dataDir(), "secrets.json"),
  run: () => join(dataDir(), "run.json"),
  tmp: () => join(dataDir(), "tmp"),
  workspace: () => join(dataDir(), "workspace"),
  artifacts: () => join(dataDir(), "artifacts"),
  artifact: (id: string) => join(dataDir(), "artifacts", `${id}.html`),
};

export const KEYCHAIN_SERVICE = "glasshouse";
