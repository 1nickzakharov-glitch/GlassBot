// Secrets (API keys). macOS: login Keychain via the `security` CLI. Elsewhere: a 0600 file.
// Keys are never returned to the UI — it only learns whether one exists.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { KEYCHAIN_SERVICE, paths } from "./paths.ts";

export type SecretStore = "keychain" | "file";

const NOT_FOUND = 44;

export class SecretStoreError extends Error {
  code = "secret-store";
}

let storeOverride: SecretStore | null = null;
let cache = new Map<string, string | null>();

export function setSecretStoreForTests(kind: SecretStore | null): void {
  storeOverride = kind;
  cache = new Map();
}

export function secretStore(): SecretStore {
  if (storeOverride) return storeOverride;
  return process.platform === "darwin" && existsSync("/usr/bin/security") ? "keychain" : "file";
}

const account = (name: string): string => `provider:${name}`;

/** Runs the `security` tool. The secret travels over stdin, never in argv. */
function security(args: string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
    if (stdin !== undefined) child.stdin.end(stdin + "\n");
    else child.stdin.end();
  });
}

function readFileStore(): Record<string, string> {
  const file = paths.secretsFile();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return { ...(parsed as Record<string, string>) };
  } catch {
    // never overwrite a file we could not understand: the user may still recover other keys from it
    throw new SecretStoreError("Файл ключей повреждён — проверьте " + file);
  }
}

function writeFileStore(all: Record<string, string>): void {
  writeFileSync(paths.secretsFile(), JSON.stringify(all), { mode: 0o600 });
}

export async function getSecret(name: string): Promise<string | null> {
  if (cache.has(name)) return cache.get(name) ?? null;
  let value: string | null = null;
  if (secretStore() === "keychain") {
    const r = await security(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account(name), "-w"]);
    if (r.code === 0) value = r.stdout.trim() || null;
    else if (r.code !== NOT_FOUND) throw new SecretStoreError("Связка ключей недоступна (код " + r.code + ")");
  } else {
    value = readFileStore()[name] ?? null;
  }
  cache.set(name, value);
  return value;
}

export async function setSecret(name: string, value: string): Promise<void> {
  const v = value.trim();
  if (!v) return deleteSecret(name);
  if (secretStore() === "keychain") {
    // "-w" last without a value makes `security` read the password from stdin
    const r = await security(["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", account(name), "-w"], v);
    if (r.code !== 0) throw new SecretStoreError("Не удалось сохранить ключ в Связке ключей (код " + r.code + ")");
  } else {
    const all = readFileStore();
    all[name] = v;
    writeFileStore(all);
  }
  cache.set(name, v);
}

export async function deleteSecret(name: string): Promise<void> {
  if (secretStore() === "keychain") {
    // 44 = nothing stored: fine either way
    await security(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account(name)]);
  } else {
    const all = readFileStore();
    delete all[name];
    if (Object.keys(all).length) writeFileStore(all);
    else { try { unlinkSync(paths.secretsFile()); } catch { /* absent */ } }
  }
  cache.set(name, null);
}

export async function hasSecret(name: string): Promise<boolean> {
  return !!(await getSecret(name));
}

export function resetSecretCache(): void {
  cache = new Map();
}
