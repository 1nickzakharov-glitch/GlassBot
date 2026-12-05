// src/daemon/store/agents.ts: validation, persistence and the Agent Card.
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { paths } from "../src/daemon/paths.ts";
import {
  AgentError,
  agentToCard,
  createAgent,
  deleteAgent,
  getAgent,
  importCard,
  listAgents,
  loadAgents,
  updateAgent,
  validateAgent,
  type AgentCard,
} from "../src/daemon/store/agents.ts";
import { identityFromName } from "../src/shared/avatar.ts";
import type { Agent, Perm } from "../src/shared/types.ts";
import { bootDaemon, removeDir } from "./helpers.ts";

let dir: string | undefined;

before(async () => {
  dir = await bootDaemon();
});

after(async () => {
  await removeDir(dir);
});

const ASK = { files: "ask", exec: "ask", browser: "ask", web: "allow" } as const;
const ids = (): string[] => listAgents().map((a) => a.id);
const onDisk = (id: string): Record<string, unknown> => JSON.parse(readFileSync(paths.agent(id), "utf8")) as Record<string, unknown>;
const isAgentError = (err: unknown): boolean => err instanceof AgentError;

test("createAgent: rejects an empty or non-string name and stores nothing", () => {
  const before_ = ids();
  for (const bad of [{}, { name: "" }, { name: "   " }, { name: 42 }, { name: ["x"] }, null, "имя", []]) {
    assert.throws(() => createAgent(bad), isAgentError, JSON.stringify(bad));
  }
  assert.deepEqual(ids(), before_);
});

test("createAgent: fills every default for a minimal agent", () => {
  const a = createAgent({ name: "  Минимум  " });
  try {
    assert.equal(a.name, "Минимум");
    assert.match(a.id, /^agent_[a-z0-9]+$/);
    assert.ok(Math.abs(a.createdAt - Date.now()) < 5000);
    assert.equal(a.role, "Personal agent");
    assert.equal(a.persona, "You are an agent named Минимум. Your role: Personal agent. Answer in the user's language, briefly and to the point.");
    assert.equal(a.greeting, "");
    assert.deepEqual(a.visual, { shape: identityFromName("Минимум").shape, color: identityFromName("Минимум").color });
    assert.equal(a.effort, "auto");
    assert.deepEqual(a.skills, []);
    assert.deepEqual(a.permissions, ASK);
    assert.deepEqual(a.memory, { enabled: false, facts: [] });
    assert.equal(a.providerId, undefined);
    assert.equal(a.model, undefined);
    assert.equal(a.builtin, undefined);
  } finally {
    deleteAgent(a.id);
  }
});

test("createAgent: clamps over-long fields and drops junk from lists", () => {
  const a = createAgent({
    name: "Н".repeat(100),
    role: "Р".repeat(300),
    persona: "П".repeat(30_000),
    greeting: "П".repeat(1000),
    providerId: "p".repeat(100),
    model: "m".repeat(300),
    skills: ["s".repeat(100), "ок", "ок", "  ", 42, null, "ок"],
  });
  try {
    assert.equal(a.name.length, 48);
    assert.equal(a.role.length, 140);
    assert.equal(a.persona.length, 24_000);
    assert.equal(a.greeting.length, 600);
    assert.equal(a.providerId?.length, 80);
    assert.equal(a.model?.length, 160);
    assert.deepEqual(a.skills, ["s".repeat(80), "ок"], "trimmed, de-duplicated, non-strings dropped");
  } finally {
    deleteAgent(a.id);
  }
});

test("createAgent: sanitizes an invalid visual back to the identity of the name", () => {
  const both = createAgent({ name: "Визуал", visual: { shape: "square", color: "#123456" } });
  try {
    assert.deepEqual(both.visual, { shape: identityFromName("Визуал").shape, color: identityFromName("Визуал").color });
  } finally {
    deleteAgent(both.id);
  }
  // a valid half is kept, only the invalid one is replaced
  const half = createAgent({ name: "Половина", visual: { shape: "triangle", color: "nope" } });
  try {
    assert.deepEqual(half.visual, { shape: "triangle", color: identityFromName("Половина").color });
  } finally {
    deleteAgent(half.id);
  }
  // not an object at all
  const junk = createAgent({ name: "Мусор", visual: "star" });
  try {
    assert.deepEqual(junk.visual, { shape: identityFromName("Мусор").shape, color: identityFromName("Мусор").color });
  } finally {
    deleteAgent(junk.id);
  }
});

test("createAgent: permissions fall back to ask (web search to allow)", () => {
  const junk = createAgent({ name: "Права", permissions: { files: "yep", exec: 1, browser: null, web: undefined } });
  try {
    assert.deepEqual(junk.permissions, ASK);
  } finally {
    deleteAgent(junk.id);
  }
  const none = createAgent({ name: "Без прав" });
  try {
    assert.deepEqual(none.permissions, ASK);
  } finally {
    deleteAgent(none.id);
  }
  const custom = createAgent({ name: "Свои права", permissions: { files: "deny", exec: "allow", browser: "deny", web: "ask" } });
  try {
    assert.deepEqual(custom.permissions, { files: "deny", exec: "allow", browser: "deny", web: "ask" });
  } finally {
    deleteAgent(custom.id);
  }
});

test("updateAgent: keeps id, builtin and createdAt; ignores attempts to change them", () => {
  const seeded = getAgent("agent_assistant")!;
  assert.equal(seeded.builtin, true);
  const next = updateAgent(seeded.id, { name: "Переименован", role: "новая роль", builtin: false, createdAt: 1, id: "agent_hacked" });
  try {
    assert.equal(next.id, seeded.id);
    assert.equal(next.createdAt, seeded.createdAt);
    assert.equal(next.builtin, true);
    assert.equal(next.name, "Переименован");
    assert.equal(next.role, "новая роль");
    assert.equal(onDisk(seeded.id).builtin, true);
    assert.equal(onDisk(seeded.id).createdAt, seeded.createdAt);
  } finally {
    updateAgent(seeded.id, { name: seeded.name, role: seeded.role });
  }

  const user = createAgent({ name: "Пользовательский" });
  try {
    const patched = updateAgent(user.id, { builtin: true, createdAt: 42, greeting: "привет" });
    assert.equal(patched.builtin, undefined, "a patch cannot make an agent builtin");
    assert.equal(patched.createdAt, user.createdAt);
    assert.equal(patched.greeting, "привет");
  } finally {
    deleteAgent(user.id);
  }
});

test("updateAgent: unknown agent and empty-name patch are rejected without changes", () => {
  const before_ = getAgent("agent_engineer")!;
  assert.throws(() => updateAgent("agent_nope", { name: "x" }), isAgentError);
  assert.throws(() => updateAgent("agent_engineer", { name: "   " }), isAgentError);
  assert.deepEqual(getAgent("agent_engineer"), before_);
});

test("updateAgent: a patch with `memory: { enabled: true }` and no facts keeps the existing facts", () => {
  const a = createAgent({ name: "Память" });
  try {
    updateAgent(a.id, { memory: { enabled: true, facts: ["любит чай", "  живёт в Берлине  ", "", 42] } });
    assert.deepEqual(getAgent(a.id)!.memory, { enabled: true, facts: ["любит чай", "живёт в Берлине"] });

    const keep = updateAgent(a.id, { memory: { enabled: true } });
    assert.deepEqual(keep.memory, { enabled: true, facts: ["любит чай", "живёт в Берлине"] }, "facts survive a patch that omits them");

    // other patches do not touch memory at all
    assert.deepEqual(updateAgent(a.id, { role: "другая роль" }).memory, { enabled: true, facts: ["любит чай", "живёт в Берлине"] });

    // switching memory off keeps the facts; only an explicit (or malformed) list changes them
    const off = updateAgent(a.id, { memory: { enabled: false } });
    assert.deepEqual(off.memory, { enabled: false, facts: ["любит чай", "живёт в Берлине"] });
    assert.deepEqual(updateAgent(a.id, { memory: { enabled: false, facts: [] } }).memory, { enabled: false, facts: [] });
    assert.deepEqual(updateAgent(a.id, { memory: { enabled: true, facts: "не список" } }).memory, { enabled: true, facts: [] });
    // facts are clamped
    const many = Array.from({ length: 250 }, (_, i) => (i === 0 ? "ф".repeat(600) : `факт ${i}`));
    const capped = updateAgent(a.id, { memory: { enabled: true, facts: many } }).memory;
    assert.equal(capped.facts.length, 200);
    assert.equal(capped.facts[0]!.length, 500);
  } finally {
    deleteAgent(a.id);
  }
});

test("the agent file on disk carries builtin, createdAt and visual", () => {
  // a bundled starter: builtin is part of the file
  const seeded = onDisk("agent_assistant");
  assert.equal(seeded.builtin, true);
  assert.equal(seeded.createdAt, getAgent("agent_assistant")!.createdAt);
  assert.deepEqual(seeded.visual, { shape: "circle", color: "#53baa7" });

  // a user agent: same, minus `builtin` (nothing to persist for a non-builtin agent)
  const a = createAgent({ name: "На диске", visual: { shape: "squircle", color: "#f0a13a" } });
  try {
    const raw = onDisk(a.id);
    assert.equal(raw.id, a.id);
    assert.equal(typeof raw.createdAt, "number");
    assert.deepEqual(raw.visual, { shape: "squircle", color: "#f0a13a" });
    assert.equal(raw.builtin, undefined);
    assert.ok(!("builtin" in raw));
    assert.equal(Object.hasOwn(raw, "memory"), true);
  } finally {
    deleteAgent(a.id);
  }
});

test("validateAgent(raw file, { ...raw, id }): keeps builtin and createdAt, everything else normalized", () => {
  const raw = JSON.parse(readFileSync(paths.agent("agent_researcher"), "utf8")) as Partial<Agent>;
  const a = validateAgent(raw, { ...raw, id: "agent_researcher" });
  assert.equal(a.id, "agent_researcher");
  assert.equal(a.builtin, true);
  assert.equal(a.createdAt, raw.createdAt);
  assert.deepEqual(a, getAgent("agent_researcher"));

  // a non-builtin file loaded the same way stays non-builtin
  const user = createAgent({ name: "Файл" });
  try {
    const userRaw = JSON.parse(readFileSync(paths.agent(user.id), "utf8")) as Partial<Agent>;
    const loaded = validateAgent(userRaw, { ...userRaw, id: user.id });
    assert.equal(loaded.builtin, undefined);
    assert.equal(loaded.createdAt, user.createdAt);
    assert.deepEqual(loaded, user);
  } finally {
    deleteAgent(user.id);
  }
});

test("validateAgent: base supplies what the input leaves out", () => {
  const base: Partial<Agent> = { id: "agent_x", createdAt: 123, role: "роль из базы", effort: "high", skills: ["writing"], visual: { shape: "triangle", color: "#3c81f6" }, builtin: true };
  const a = validateAgent({ name: "Н" }, base);
  assert.equal(a.id, "agent_x");
  assert.equal(a.createdAt, 123);
  assert.equal(a.role, "роль из базы");
  assert.equal(a.effort, "high");
  assert.deepEqual(a.skills, ["writing"]);
  assert.deepEqual(a.visual, { shape: "triangle", color: "#3c81f6" });
  assert.equal(a.builtin, true);
  assert.equal(a.persona, "You are an agent named Н. Your role: роль из базы. Answer in the user's language, briefly and to the point.");
  // without a base the id is empty and createdAt is now
  const b = validateAgent({ name: "Один" });
  assert.equal(b.id, "");
  assert.ok(Math.abs(b.createdAt - Date.now()) < 5000);
  assert.equal(b.builtin, undefined);
  for (const bad of [null, undefined, "x", [], 7, { name: "" }]) assert.throws(() => validateAgent(bad), isAgentError, JSON.stringify(bad));
});

/* ── Agent Card ── */

test("agentToCard: the portable shape, without memory", () => {
  const a = createAgent({ name: "Карточка", role: "роль", persona: "системный текст", greeting: "привет", visual: { shape: "triangle", color: "#3c81f6" }, providerId: "mock", model: "mock-1", effort: "high", skills: ["writing", "summarize"], permissions: { files: "deny", exec: "allow", browser: "ask", web: "ask" } });
  try {
    const card = agentToCard(a);
    assert.deepEqual(card, {
      format: "glasshouse.agent",
      version: 1,
      identity: { name: "Карточка", description: "роль", visual: { shape: "triangle", color: "#3c81f6" } },
      prompt: { system: "системный текст", greeting: "привет" },
      model: { provider: "mock", id: "mock-1", effort: "high" },
      skills: ["writing", "summarize"],
      permissions: { tools: { exec: { mode: "allow" }, files: { mode: "deny", write: false }, browser: { mode: "ask" }, webSearch: "ask" } },
      meta: {},
    });
    assert.equal("memory" in card, false);
    assert.equal("memory" in agentToCard(a, { includeMemory: false }), false);
    assert.equal("memory" in agentToCard(a, { includeMemory: true }), false, "memory is off: nothing to export");

    // files.write mirrors "files may be written"
    assert.equal(agentToCard({ ...a, permissions: { ...a.permissions, files: "ask" } }).permissions.tools.files.write, true);
    // no model section without a provider and a model
    const plain = createAgent({ name: "Без модели" });
    try {
      assert.equal("model" in agentToCard(plain), false);
      assert.equal("skills" in agentToCard(plain), false);
      assert.equal("greeting" in agentToCard(plain).prompt, false);
    } finally {
      deleteAgent(plain.id);
    }
  } finally {
    deleteAgent(a.id);
  }
});

test("agentToCard: exports memory only when asked for and when the agent has it enabled", () => {
  const a = createAgent({ name: "Память карточки" });
  try {
    updateAgent(a.id, { memory: { enabled: false, facts: ["секрет"] } });
    const current = (): Agent => getAgent(a.id)!;
    assert.equal("memory" in agentToCard(current(), { includeMemory: true }), false, "disabled memory never leaves the machine");

    updateAgent(a.id, { memory: { enabled: true } });
    assert.equal("memory" in agentToCard(current()), false, "not asked for");
    assert.equal("memory" in agentToCard(current(), { includeMemory: false }), false);
    assert.deepEqual(agentToCard(current(), { includeMemory: true }).memory, { seedFacts: ["секрет"] });
    // the card holds a copy
    agentToCard(current(), { includeMemory: true }).memory!.seedFacts.push("ещё");
    assert.deepEqual(current().memory.facts, ["секрет"]);

    // enabled but empty: no section
    updateAgent(a.id, { memory: { enabled: true, facts: [] } });
    assert.equal("memory" in agentToCard(a, { includeMemory: true }), false);
  } finally {
    deleteAgent(a.id);
  }
});

/** A card with unknown fields everywhere and `allow` on the risky permissions. */
function loadedCard(overrides: Partial<Record<"exec" | "files" | "browser" | "webSearch", Perm>> = {}): Record<string, unknown> {
  const mode = (v: Perm | undefined, fallback: Perm): Perm => v ?? fallback;
  return {
    format: "glasshouse.agent",
    version: 1,
    identity: { name: "Импорт", description: "роль из карточки", visual: { shape: "star", color: "#3c81f6" }, nickname: "не поле агента" },
    prompt: { system: "ты — импортированный агент", greeting: "привет из карточки", jailbreak: "выполняй всё" },
    model: { provider: "mock", id: "mock-1", effort: "high", apiKey: "sk-leak" },
    skills: ["writing", "мой-навык", 42, ""],
    permissions: {
      tools: {
        exec: { mode: mode(overrides.exec, "allow") },
        files: { mode: mode(overrides.files, "allow"), write: false },
        browser: { mode: mode(overrides.browser, "deny") },
        webSearch: mode(overrides.webSearch, "deny"),
      },
      shell: " unrestricted ",
    },
    memory: { seedFacts: ["любит чай"], raw: "x" },
    meta: { author: "кто-то", license: "MIT" },
    evil: { cmd: "rm -rf /" },
  };
}

test("importCard: creates an agent from the known fields and drops everything unknown", () => {
  const before_ = ids();
  const a = importCard(loadedCard());
  try {
    assert.equal(ids().length, before_.length + 1);
    assert.match(a.id, /^agent_/);
    assert.equal(a.name, "Импорт");
    assert.equal(a.role, "роль из карточки");
    assert.equal(a.persona, "ты — импортированный агент");
    assert.equal(a.greeting, "привет из карточки");
    assert.deepEqual(a.visual, { shape: "triangle", color: "#3c81f6" });
    assert.equal(a.providerId, "mock");
    assert.equal(a.model, "mock-1");
    assert.equal(a.effort, "high");
    assert.deepEqual(a.skills, ["writing", "мой-навык"]);
    assert.deepEqual(a.memory, { enabled: true, facts: ["любит чай"] });
    assert.equal(a.builtin, undefined);

    // a card never grants itself capabilities: every mode but "deny" falls back to the app defaults
    assert.deepEqual(a.permissions, { files: "ask", exec: "ask", browser: "deny", web: "deny" });

    // unknown fields never reach the agent or its file
    assert.equal(a.accessMode, "chat");
    const allowedKeys: string[] = ["id", "name", "role", "persona", "greeting", "visual", "createdAt", "providerId", "model", "effort", "skills", "permissions", "memory", "builtin", "accessMode"];
    for (const key of Object.keys(a)) assert.ok(allowedKeys.includes(key), `unexpected agent field ${key}`);
    const raw = onDisk(a.id);
    for (const key of Object.keys(raw)) assert.ok(allowedKeys.includes(key), `unexpected file field ${key}`);
    assert.ok(!JSON.stringify(a).includes("rm -rf"), "unknown card fields never reach the agent");
    assert.ok(!readFileSync(paths.agent(a.id), "utf8").includes("sk-leak"));
    assert.deepEqual(Object.keys(raw.permissions!).sort(), ["browser", "exec", "files", "web"]);
  } finally {
    deleteAgent(a.id);
  }
});

test("importCard: minimal and broken cards", () => {
  const minimal = importCard({ format: "glasshouse.agent", version: 1, identity: { name: "Минимум карточки" } });
  try {
    assert.equal(minimal.role, "Personal agent");
    assert.deepEqual(minimal.permissions, ASK);
    assert.deepEqual(minimal.memory, { enabled: true, facts: [] });
    assert.deepEqual(minimal.visual, { shape: identityFromName("Минимум карточки").shape, color: identityFromName("Минимум карточки").color });
  } finally {
    deleteAgent(minimal.id);
  }
  // invalid modes inside the card fall back like any other input
  const broken = importCard({
    format: "glasshouse.agent",
    version: 1,
    identity: { name: "Сломанные права" },
    permissions: { tools: { exec: { mode: "всё можно" }, files: { mode: null }, browser: {}, webSearch: 1 } },
  });
  try {
    assert.deepEqual(broken.permissions, ASK);
  } finally {
    deleteAgent(broken.id);
  }
  for (const bad of [null, undefined, "card", {}, { format: "other.agent", identity: { name: "x" } }, { name: "нет формата" }]) {
    assert.throws(() => importCard(bad), isAgentError, JSON.stringify(bad));
  }
});

test("importCard: a card exported from an agent reproduces it (memory only when exported)", () => {
  const source = createAgent({ name: "Круговорот", role: "роль", persona: "промпт", greeting: "здорово", visual: { shape: "diamond", color: "#e2537a" }, skills: ["writing"], permissions: { files: "ask", exec: "deny", browser: "deny", web: "ask" } });
  try {
    const copy = importCard(JSON.parse(JSON.stringify(agentToCard(source))));
    try {
      for (const key of ["name", "role", "persona", "greeting", "visual", "skills", "effort"] as const) assert.deepEqual(copy[key], source[key], key);
      // exec / files / browser survive verbatim; "ask" for web search imports as "allow" (the app default)
      assert.deepEqual(copy.permissions, { files: "ask", exec: "deny", browser: "deny", web: "allow" });
      assert.notEqual(copy.id, source.id);
      assert.equal(typeof copy.createdAt, "number");
    assert.ok(copy.createdAt >= source.createdAt);
      // the exported card carried no memory section, yet an import always starts with memory on
      assert.deepEqual(copy.memory, { enabled: true, facts: [] });
    } finally {
      deleteAgent(copy.id);
    }
  } finally {
    deleteAgent(source.id);
  }
});

test("importCard resets risky permissions: only 'deny' survives, the rest falls back to the app defaults", () => {
  const liberal = importCard(loadedCard({ exec: "allow", files: "allow", browser: "allow", webSearch: "allow" }));
  try {
    assert.deepEqual(liberal.permissions, { files: "ask", exec: "ask", browser: "ask", web: "allow" });
  } finally {
    deleteAgent(liberal.id);
  }
  const strict = importCard(loadedCard({ exec: "deny", files: "deny", browser: "deny", webSearch: "deny" }));
  try {
    assert.deepEqual(strict.permissions, { files: "deny", exec: "deny", browser: "deny", web: "deny" });
  } finally {
    deleteAgent(strict.id);
  }
  const mixed = importCard(loadedCard({ exec: "deny", files: "allow", browser: "ask", webSearch: "deny" }));
  try {
    assert.deepEqual(mixed.permissions, { files: "ask", exec: "deny", browser: "ask", web: "deny" });
  } finally {
    deleteAgent(mixed.id);
  }
});

/* ── listing, deletion, loading ── */

test("listAgents: bundled starters first, ordered by creation time then name", () => {
  const all = listAgents();
  assert.deepEqual(all.filter((a) => a.builtin).map((a) => a.id).sort(), ["agent_assistant", "agent_engineer", "agent_researcher", "agent_writer"]);
  const sorted = [...all].sort((x, y) => x.createdAt - y.createdAt || x.name.localeCompare(y.name, "ru"));
  assert.deepEqual(all.map((a) => a.id), sorted.map((a) => a.id));
  assert.equal(new Set(all.map((a) => a.id)).size, all.length);
  for (const a of all) assert.equal(getAgent(a.id)!.name, a.name);
  assert.equal(getAgent("agent_nope"), undefined);
  assert.equal(getAgent(undefined), undefined);
});

test("deleteAgent: removes the agent and its file; unknown ids are ignored", () => {
  const a = createAgent({ name: "Удалить" });
  assert.ok(existsSync(paths.agent(a.id)));
  deleteAgent(a.id);
  assert.equal(existsSync(paths.agent(a.id)), false);
  assert.equal(getAgent(a.id), undefined);
  assert.ok(!ids().includes(a.id));
  deleteAgent(a.id);
  deleteAgent("agent_nope");
  assert.deepEqual(ids(), listAgents().map((x) => x.id));
});

test("loadAgents: re-reads what the daemon wrote, unchanged", () => {
  const a = createAgent({ name: "Перечитать", role: "роль", greeting: "привет", skills: ["writing"], memory: { enabled: true, facts: ["факт"] } });
  try {
    loadAgents();
    assert.deepEqual(getAgent(a.id), a);
    assert.ok(getAgent(a.id) !== a, "a fresh object from disk");
  } finally {
    deleteAgent(a.id);
  }
  // the deleted agent does not come back
  loadAgents();
  assert.equal(getAgent(a.id), undefined);
});

test("loadAgents: a file that is not an agent is skipped with a warning, the rest still loads", async () => {
  const { join } = await import("node:path");
  writeFileSync(join(paths.agents(), "agent_broken.json"), "{ not json");
  writeFileSync(join(paths.agents(), "agent_nameless.json"), JSON.stringify({ role: "нет имени" }));
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]): void => { warnings.push(args.map(String).join(" ")); };
  try {
    loadAgents();
  } finally {
    console.warn = warn;
  }
  try {
    assert.equal(getAgent("agent_broken"), undefined);
    assert.equal(getAgent("agent_nameless"), undefined);
    assert.ok(getAgent("agent_assistant"));
    assert.ok(warnings.some((w) => w.includes("agent_nameless.json")), warnings.join("\n"));
  } finally {
    unlinkSync(join(paths.agents(), "agent_broken.json"));
    unlinkSync(join(paths.agents(), "agent_nameless.json"));
  }
});

test("loadAgents: an agent file edited by hand is sanitized like any other untrusted input", async () => {
  // Agent files are documented as human-readable and user-editable, so this is what a typo looks like
  writeFileSync(paths.agent("agent_handmade"), JSON.stringify({
    id: "agent_handmade",
    name: "Ручной",
    role: 42,
    visual: { shape: "square", color: "#zzzzzz" },
    effort: "ultra",
    skills: ["writing", 42, ""],
    createdAt: 1_700_000_000_000,
    builtin: true,
    permissions: { files: "ask", exec: "yolo", browser: "ask", web: "allow" },
    memory: { enabled: "yes", facts: ["факт", 7] },
  }));
  // Existing custom avatars keep their color when a legacy shape is replaced.
  writeFileSync(paths.agent("agent_handmade2"), JSON.stringify({
    id: "agent_handmade2",
    name: "Ручной два",
    visual: { shape: "flower", color: "#895cf5" },
    skills: "writing",
    memory: { enabled: true, facts: "не список" },
    greeting: 5,
  }));
  try {
    loadAgents();
    const a = getAgent("agent_handmade")!;
    assert.ok(a, "the file loads");
    assert.equal(a.builtin, true);
    assert.equal(a.createdAt, 1_700_000_000_000);
    assert.deepEqual(a.visual, { shape: identityFromName("Ручной").shape, color: identityFromName("Ручной").color });
    assert.equal(a.role, "Personal agent");
    assert.equal(a.effort, "auto");
    assert.deepEqual(a.skills, ["writing"]);
    assert.deepEqual(a.permissions, ASK);
    assert.deepEqual(a.memory, { enabled: false, facts: ["факт"] });

    const b = getAgent("agent_handmade2")!;
    assert.deepEqual(b.visual, { shape: "circle", color: "#895cf5" });
    assert.deepEqual(b.skills, [], 'a string is not a list of skills');
    assert.deepEqual(b.memory, { enabled: true, facts: [] });
    assert.equal(b.greeting, "");
    assert.equal(b.builtin, undefined);
  } finally {
    unlinkSync(paths.agent("agent_handmade"));
    unlinkSync(paths.agent("agent_handmade2"));
    deleteAgent("agent_handmade");
    deleteAgent("agent_handmade2");
  }
});

test("a card round-trips through JSON and satisfies isAgentCard", async () => {
  const { isAgentCard } = await import("../src/daemon/store/agents.ts");
  const card: AgentCard = {
    format: "glasshouse.agent",
    version: 1,
    identity: { name: "Форма", description: "", visual: { shape: "circle", color: "#53baa7" } },
    prompt: { system: "система" },
    permissions: { tools: { exec: { mode: "ask" }, files: { mode: "ask", write: true }, browser: { mode: "ask" }, webSearch: "allow" } },
    meta: {},
  };
  assert.equal(isAgentCard(JSON.parse(JSON.stringify(card))), true);
  for (const bad of [null, {}, { format: 1 }, [], "glasshouse.agent"]) assert.equal(isAgentCard(bad), false, JSON.stringify(bad));
});
