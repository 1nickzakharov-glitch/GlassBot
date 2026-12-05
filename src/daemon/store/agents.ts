// Agents live as one human-readable JSON file each (Agent Card format) in <data>/agents/.
import { STARTERS } from "../../shared/starters.ts";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Effort, Perm } from "../../shared/types.ts";
import { emit } from "../bus.ts";
import { paths } from "../paths.ts";
import { identityFromName, isPaletteColor, normalizeAvatarShape } from "../../shared/avatar.ts";
import { isCardSource, type Agent, type CardFinish, type ModelSelection } from "../../shared/types.ts";
import { readJsonSync, writeJsonSync } from "./json.ts";

export class AgentError extends Error {
  code = "agent";
}

const MAX_NAME = 48;
const MAX_ROLE = 140;
const MAX_PERSONA = 24_000;
const MAX_GREETING = 600;

export const DEFAULT_PERMISSIONS = { files: "ask", exec: "ask", browser: "ask", web: "allow" } as const satisfies Record<string, Perm>;

export function isPerm(v: unknown): v is Perm {
  return v === "deny" || v === "ask" || v === "allow";
}

export function isEffort(v: unknown): v is Effort {
  return v === "auto" || v === "low" || v === "medium" || v === "high";
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const clean = (v: unknown, max: number): string => str(v, max).trim();

export function defaultPersona(name: string, role: string): string {
  return `You are an agent named ${name}. Your role: ${role || "helping the user with everyday tasks"}. Answer in the user's language, briefly and to the point.`;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});

function modelSelection(value: unknown): ModelSelection | undefined {
  const v = rec(value);
  const providerId = clean(v.providerId, 80);
  const model = clean(v.model, 160);
  return providerId ? { providerId, ...(model ? { model } : {}) } : undefined;
}

/**
 * Normalizes untrusted input (HTTP body, imported card) into a valid Agent or throws AgentError.
 * `base` supplies identity fields (id, createdAt) and fallbacks for anything missing.
 */
export function validateAgent(input: unknown, base?: Partial<Agent>): Agent {
  if (!input || typeof input !== "object") throw new AgentError("Ожидается объект агента");
  const v = rec(input);
  const name = clean(v.name, MAX_NAME);
  if (!name) throw new AgentError("У агента должно быть имя");

  const role = typeof v.role === "string" ? clean(v.role, MAX_ROLE) : (base?.role ?? "Personal agent");
  const visualIn = rec(v.visual);
  const visual = base?.visual ?? identityFromName(name);
  const permsIn = rec(v.permissions);
  const memoryIn = rec(v.memory);
  const skillsIn = Array.isArray(v.skills) ? v.skills.map((s) => clean(s, 80)).filter(Boolean) : (base?.skills ?? []);
  const fallback = modelSelection(v.fallback);
  const helper = modelSelection(v.helper);
  const factsIn = Array.isArray(memoryIn.facts)
    ? memoryIn.facts.map((f) => clean(f, 500)).filter(Boolean).slice(0, 200)
    : (base?.memory?.facts ?? []);

  return {
    id: base?.id ?? "",
    name,
    role,
    persona: typeof v.persona === "string" ? clean(v.persona, MAX_PERSONA) : (base?.persona ?? defaultPersona(name, role)),
    greeting: clean(v.greeting, MAX_GREETING),
    visual: {
      shape: normalizeAvatarShape(visualIn.shape) ?? visual.shape,
      color: isPaletteColor(visualIn.color) ? visualIn.color : visual.color,
    },
    createdAt: base?.createdAt ?? Date.now(),
    ...(base?.installedCardSource ? { installedCardSource: base.installedCardSource } : {}),
    providerId: clean(v.providerId, 80) || undefined,
    model: clean(v.model, 160) || undefined,
    effort: isEffort(v.effort) ? v.effort : (base?.effort ?? "auto"),
    ...(v.accessMode === "chat" || v.accessMode === "provider" ? { accessMode: v.accessMode } : {}),
    ...(fallback ? { fallback } : {}),
    ...(helper ? { helper } : {}),
    skills: [...new Set(skillsIn)],
    permissions: {
      files: isPerm(permsIn.files) ? permsIn.files : "ask",
      exec: isPerm(permsIn.exec) ? permsIn.exec : "ask",
      browser: isPerm(permsIn.browser) ? permsIn.browser : "ask",
      web: isPerm(permsIn.web) ? permsIn.web : "allow",
    },
    memory: { enabled: memoryIn.enabled === true, facts: factsIn },
    builtin: base?.builtin,
  };
}

/* ── First-run agents ── */

/** Bump when the bundled starters change and should be written again for existing users. */
export const SEED_VERSION = 1;

const agents = new Map<string, Agent>();

export function getAgent(id: string | undefined | null): Agent | undefined {
  return id ? agents.get(id) : undefined;
}

export function listAgents(): Agent[] {
  return [...agents.values()].sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name, "ru"));
}

/** Writes the bundled starter agents that are not on disk yet (never overwrites user edits). */
/** Best-effort user language for the starter agents: explicit override, then the environment, then the system locale. */
export function detectLang(): "ru" | "en" {
  const env = [process.env.GLASSHOUSE_LANG, process.env.LANG, process.env.LC_ALL, process.env.LC_MESSAGES].find((v) => v && v.trim());
  if (env) return /^ru/i.test(env.trim()) ? "ru" : "en";
  if (/^ru/i.test(Intl.DateTimeFormat().resolvedOptions().locale)) return "ru";
  if (process.platform === "darwin") {
    try {
      const prefs = execFileSync("defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", timeout: 1500 });
      if (/^\s*"?ru[-_]/im.test(prefs)) return "ru";
    } catch {
      // the locale answer stands
    }
  }
  return "en";
}

/** Writes the starter agents once (per data directory). Files that already exist are left alone. */
export function seedAgents(lang: "ru" | "en" = detectLang()): void {
  const now = Date.now();
  STARTERS[lang].forEach((a, i) => {
    if (existsSync(paths.agent(a.id))) return;
    // one millisecond apart, so the team keeps the intended order
    const full = validateAgent(a, { ...a, builtin: true, createdAt: now + i });
    agents.set(a.id, full);
    writeJsonSync(paths.agent(a.id), full);
  });
}

export function loadAgents(): void {
  const dir = paths.agents();
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json")) continue;
    const raw = readJsonSync<unknown>(join(dir, f), null);
    if (!raw) continue;
    try {
      const fileId = f.slice(0, -5);
      const meta = raw as Partial<Agent>;
      // identity comes from the file, but the file is still untrusted input: used as the source of
      // fallbacks it would let an invalid visual / effort / role survive validation
      const a = validateAgent(raw, { id: fileId, builtin: meta.builtin, createdAt: meta.createdAt, installedCardSource: isCardSource(meta.installedCardSource) ? meta.installedCardSource : undefined });
      agents.set(a.id, a);
    } catch (err) {
      console.warn(`[agents] пропущен файл ${f}: ${err instanceof Error ? err.message : err}`);
    }
  }
}

export function newAgentId(): string {
  return `agent_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function createAgent(input: unknown, installedCardSource?: string): Agent {
  const id = newAgentId();
  const a = validateAgent(input, { id, createdAt: Date.now(), skills: [], installedCardSource });
  writeJsonSync(paths.agent(id), a);
  agents.set(id, a);
  emit({ type: "agents.changed" });
  return a;
}

export function updateAgent(id: string, patch: unknown): Agent {
  const cur = agents.get(id);
  if (!cur) throw new AgentError("Агент не найден");
  const next = validateAgent({ ...cur, ...(patch && typeof patch === "object" ? (patch as object) : {}) }, cur);
  writeJsonSync(paths.agent(id), next);
  agents.set(id, next);
  emit({ type: "agents.changed" });
  return next;
}

export function deleteAgent(id: string): void {
  if (!agents.has(id)) return;
  agents.delete(id);
  try { unlinkSync(paths.agent(id)); } catch { /* already gone */ }
  emit({ type: "agents.changed" });
}

/* ── Agent Card (portable, shareable) ── */

export interface AgentCard {
  format: "glasshouse.agent";
  version: 1;
  identity: { name: string; description: string; visual: { shape: string; color: string } };
  prompt: { system: string; greeting?: string };
  model?: { provider: string; id?: string; effort?: Effort };
  skills?: string[];
  permissions: {
    tools: { exec: { mode: Perm }; files: { mode: Perm; write: boolean }; browser: { mode: Perm }; webSearch: Perm };
  };
  memory?: { seedFacts: string[] };
  meta: { author?: string; license?: string; homepage?: string; portable?: true; foil?: 0 | 1 | 2; finish?: CardFinish; source?: string };
}

export function isAgentCard(v: unknown): v is AgentCard {
  return !!v && typeof v === "object" && (v as { format?: unknown }).format === "glasshouse.agent";
}

/** Memory is opt-in: it never leaves the machine unless the agent allows it. */
export function agentToCard(a: Agent, opts: { includeMemory?: boolean } = {}): AgentCard {
  const card: AgentCard = {
    format: "glasshouse.agent",
    version: 1,
    identity: { name: a.name, description: a.role, visual: { ...a.visual } },
    prompt: { system: a.persona, ...(a.greeting ? { greeting: a.greeting } : {}) },
    permissions: {
      tools: {
        exec: { mode: a.permissions.exec },
        files: { mode: a.permissions.files, write: a.permissions.files !== "deny" },
        browser: { mode: a.permissions.browser },
        webSearch: a.permissions.web,
      },
    },
    meta: {},
  };
  if (a.providerId || a.model) card.model = { provider: a.providerId ?? "", ...(a.model ? { id: a.model } : {}), effort: a.effort };
  if (a.skills.length) card.skills = [...a.skills];
  if (opts.includeMemory && a.memory.enabled && a.memory.facts.length) card.memory = { seedFacts: [...a.memory.facts] };
  return card;
}

/** Imports a card as a new local agent. Unknown fields are dropped; memory is copied only if the card carries it. */
function importedPerm(mode: unknown, fallback: Perm): Perm {
  return mode === "deny" ? "deny" : fallback;
}

export function importCard(input: unknown): Agent {
  if (!isAgentCard(input) || ![0, 1].includes(input.version)) throw new AgentError("Это не карточка агента GlassBot");
  const c = input;
  const tools = c.permissions?.tools;
  return createAgent({
    accessMode: "chat",
    name: c.identity?.name,
    role: c.identity?.description,
    persona: c.prompt?.system,
    greeting: c.prompt?.greeting,
    visual: c.identity?.visual,
    providerId: c.meta?.portable === true ? undefined : c.model?.provider,
    model: c.meta?.portable === true ? undefined : c.model?.id,
    effort: c.model?.effort,
    skills: c.skills,
    permissions: tools
      ? {
          // the card is untrusted input: it may restrict itself, but never grants itself capabilities.
          // Everything falls back to the app defaults — web search on, files / commands / browser on ask.
          exec: importedPerm(tools.exec?.mode, "ask"),
          files: importedPerm(tools.files?.mode, "ask"),
          browser: importedPerm(tools.browser?.mode, "ask"),
          web: importedPerm(tools.webSearch, "allow"),
        }
      : undefined,
    memory: c.meta?.portable === true ? { enabled: false, facts: [] } : { enabled: true, facts: c.memory?.seedFacts ?? [] },
  }, c.meta?.portable === true && isCardSource(c.meta.source) ? c.meta.source : undefined);
}
