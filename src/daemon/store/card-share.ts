import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import qrcode from "qrcode-generator";
import { cardFinish, isCardSource, OBSIDIAN_INSTALLS, type Agent, type CardPreview, type SharedCard } from "../../shared/types.ts";
import { skillById } from "../skills/registry.ts";
import { agentToCard, AgentError, isAgentCard, validateAgent, type AgentCard } from "./agents.ts";
import { cardSource, installCount, installReceipt } from "./card-installs.ts";

const PREFIX = "GH3-";
const QR_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
const RADIX = QR_ALPHABET.length;
const MAX_QR_MODULES = 61;
const DENIED_TOOLS: AgentCard["permissions"]["tools"] = { files: { mode: "deny", write: false }, exec: { mode: "deny" }, browser: { mode: "deny" }, webSearch: "deny" };
const MAX_CARD_BYTES = 150_000;

function portableCard(agent: Agent): AgentCard {
  const card = agentToCard(agent);
  card.meta.portable = true;
  card.skills = agent.skills.filter((id) => skillById(id)?.source === "builtin");
  card.permissions.tools = DENIED_TOOLS;
  return card;
}

// Pack two bytes into three QR alphanumeric characters, with two characters for a trailing byte.
function toQrText(bytes: Uint8Array): string {
  const tokens: string[] = [];
  for (let i = 0; i < bytes.length; i += 2) {
    const tail = i + 1 === bytes.length;
    const value = tail ? bytes[i]! : bytes[i]! * 256 + bytes[i + 1]!;
    tokens.push(QR_ALPHABET[value % RADIX]!, QR_ALPHABET[Math.floor(value / RADIX) % RADIX]!);
    if (!tail) tokens.push(QR_ALPHABET[Math.floor(value / (RADIX * RADIX))]!);
  }
  return tokens.join("");
}

function fromQrText(text: string): Buffer {
  if (!text || text.length % 3 === 1) throw new Error("length");
  const output = Buffer.alloc(Math.floor(text.length * 2 / 3));
  let pos = 0;
  for (let i = 0; i < text.length; i += 3) {
    const tail = i + 2 === text.length;
    const a = QR_ALPHABET.indexOf(text[i]!);
    const b = QR_ALPHABET.indexOf(text[i + 1]!);
    const c = tail ? 0 : QR_ALPHABET.indexOf(text[i + 2]!);
    const value = a + b * RADIX + c * RADIX * RADIX;
    if (Math.min(a, b, c) < 0 || value > (tail ? 255 : 65535)) throw new Error("alphabet");
    if (!tail) output[pos++] = value >> 8;
    output[pos++] = value & 255;
  }
  return output;
}

function encode(card: AgentCard): string {
  const tuple = [
    card.identity.name, card.identity.description, card.identity.visual.shape, card.identity.visual.color,
    card.prompt.system, card.prompt.greeting ?? "", card.model, card.skills, card.meta.foil, card.meta.finish, card.meta.source,
  ];
  while (tuple.at(-1) === undefined) tuple.pop();
  return PREFIX + toQrText(deflateRawSync(JSON.stringify(tuple)));
}

function unpack(value: unknown): AgentCard {
  if (!Array.isArray(value) || value.length < 6 || value.length > 11 ||
    value.slice(0, 6).some((item) => typeof item !== "string")) throw new Error("profile");
  const [name, description, shape, color, system, greeting, model, skills, foil, finish, source] = value;
  return {
    format: "glasshouse.agent", version: 1,
    identity: { name, description, visual: { shape, color } },
    prompt: { system, ...(greeting ? { greeting } : {}) },
    permissions: { tools: DENIED_TOOLS }, meta: {
      portable: true, ...(foil === 1 || foil === 2 ? { foil } : {}),
      ...(finish ? { finish: cardFinish(finish) } : {}),
      ...(isCardSource(source) ? { source } : {}),
    },
    ...(model && typeof model === "object" ? { model } : {}),
    skills: Array.isArray(skills) ? skills.filter((item): item is string => typeof item === "string") : [],
  };
}

export function decodeCard(code: string): AgentCard {
  if (code.length > MAX_CARD_BYTES) throw new AgentError("Некорректный код карточки");
  try {
    const compact = /^GH[23]-/.test(code);
    if (!compact && !/^GH1-[A-Za-z0-9_-]+$/.test(code)) throw new Error("prefix");
    const zipped = compact ? fromQrText(code.slice(PREFIX.length)) : Buffer.from(code.slice(4), "base64url");
    const data: unknown = JSON.parse(inflateRawSync(zipped, { maxOutputLength: MAX_CARD_BYTES }).toString("utf8"));
    if (compact) return unpack(data);
    if (!isAgentCard(data) || data.version !== 1) throw new Error("version");
    return data;
  } catch {
    throw new AgentError("Код карточки повреждён или версия не поддерживается");
  }
}

function cardNumber(code: string): string {
  return createHash("sha256").update(code).digest("hex").slice(0, 8).toUpperCase();
}

export function previewCard(input: unknown): CardPreview {
  const card = typeof input === "string" ? decodeCard(input.trim()) : input;
  if (!isAgentCard(card) || ![0, 1].includes(card.version)) throw new AgentError("Ожидается карточка GlassBot");
  const a = validateAgent({
    name: card.identity?.name, role: card.identity?.description, visual: card.identity?.visual,
    persona: card.prompt?.system, greeting: card.prompt?.greeting, skills: [],
  });
  const foil = card.meta?.foil === 1 || card.meta?.foil === 2 ? card.meta.foil : 0;
  const numbered = { ...card, meta: { ...card.meta, foil: undefined, finish: undefined, source: undefined } };
  const legacy = "GH1-" + deflateRawSync(JSON.stringify(numbered)).toString("base64url");
  return {
    number: cardNumber(legacy), foil, finish: cardFinish(card.meta?.finish),
    name: a.name, role: a.role, visual: a.visual, instructions: a.persona, greeting: a.greeting,
    modelHint: typeof card.model?.id === "string" ? card.model.id.slice(0, 160) : "",
  };
}

export function shareCard(agent: Agent): SharedCard {
  const card = portableCard(agent);
  const installs = installCount(agent.id);
  card.meta.source = cardSource(agent.id);
  if (installs >= OBSIDIAN_INSTALLS) card.meta.finish = "obsidian";
  const preview = previewCard(card);
  const code = encode(card);
  const number = preview.number!;
  let qr: string | undefined;
  let qrModules: number | undefined;
  if (code.length <= 360) {
    const matrix = qrcode(0, "M");
    matrix.addData(code, "Alphanumeric");
    matrix.make();
    if (matrix.getModuleCount() <= MAX_QR_MODULES) {
      qrModules = matrix.getModuleCount();
      qr = matrix.createDataURL(4, 16);
    }
  }
  return { ...preview, code, number, qr, qrModules, installs, card, installReceipt: installReceipt(agent.installedCardSource) };
}
