import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { join } from "node:path";
import { isCardSource } from "../../shared/types.ts";
import { paths } from "../paths.ts";
import { AgentError } from "./agents.ts";
import { readJsonSync, writeJsonSync } from "./json.ts";

const receiptPrefix = "GHR1";
const installedFile = () => join(paths.root(), "card-installs.json");
const keyFile = () => join(paths.root(), "card-install-key.json");

function installationKey() {
  const saved = readJsonSync<{ privateKey?: string } | null>(keyFile(), null);
  if (saved?.privateKey) return createPrivateKey(saved.privateKey);
  const { privateKey } = generateKeyPairSync("ed25519");
  writeJsonSync(keyFile(), { privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) });
  return privateKey;
}

function publicBytes(privateKey: ReturnType<typeof installationKey>): Buffer {
  return createPublicKey(privateKey).export({ type: "spki", format: "der" });
}

export function cardSource(agentId: string): string {
  return createHash("sha256").update(publicBytes(installationKey())).update(agentId).digest("hex").slice(0, 20).toUpperCase();
}

export function installReceipt(source: string | undefined): string | undefined {
  if (!isCardSource(source)) return undefined;
  const key = installationKey();
  const body = `${receiptPrefix}.${source}.${publicBytes(key).toString("base64url")}`;
  return body + "." + sign(null, Buffer.from(body), key).toString("base64url");
}

function installedBy(agentId: string): string[] {
  const record = readJsonSync<Record<string, string[]> | null>(installedFile(), null);
  return record && Object.hasOwn(record, agentId) && Array.isArray(record[agentId]) ? record[agentId] : [];
}

export function installCount(agentId: string): number {
  return installedBy(agentId).length;
}

export function acceptInstallReceipt(agentId: string, receipt: string): void {
  const parts = receipt.trim().split(".");
  const [prefix, source, publicKey, signature] = parts;
  let identity: string;
  try {
    if (parts.length !== 4 || prefix !== receiptPrefix || source !== cardSource(agentId) ||
      !publicKey || !/^[A-Za-z0-9_-]{59}$/.test(publicKey) ||
      !signature || !/^[A-Za-z0-9_-]{86}$/.test(signature)) throw new Error("format");
    const der = Buffer.from(publicKey, "base64url");
    const sig = Buffer.from(signature, "base64url");
    if (publicKey !== der.toString("base64url") || signature !== sig.toString("base64url")) throw new Error("encoding");
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(parts.slice(0, 3).join(".")), key, sig)) throw new Error("signature");
    if (der.equals(publicBytes(installationKey()))) throw new AgentError("Собственная установка не засчитывается");
    identity = createHash("sha256").update(der).digest("base64url");
  } catch (err) {
    if (err instanceof AgentError) throw err;
    throw new AgentError("Подтверждение недействительно или относится к другой карточке");
  }

  const current = installedBy(agentId);
  if (current.includes(identity)) return;
  const record = readJsonSync<Record<string, string[]>>(installedFile(), {}) ?? {};
  writeJsonSync(installedFile(), { ...record, [agentId]: [...current, identity] });
}
