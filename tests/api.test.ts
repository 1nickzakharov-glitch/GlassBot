// src/daemon/api.ts + src/daemon/server.ts: the real API over a real server (mock engine, temp data dir).
// Security checks (Host / Origin / the custom request header / JSON content type) and the routes the UI calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { generateKeyPairSync, sign } from "node:crypto";
import type { AgentCard } from "../src/daemon/store/agents.ts";
import { request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { startScheduler } from "../src/daemon/routines/scheduler.ts";
import { paths } from "../src/daemon/paths.ts";
import { MockProvider } from "../src/daemon/providers/mock.ts";
import { freePort, startServer, type RunningServer } from "../src/daemon/server.ts";
import type { Agent, CardPreview, MessagesPage, Routine, RoutineRun, Session, Settings, SharedCard, StateSnapshot } from "../src/shared/types.ts";
import { api, bootDaemon, http, JSON_HEADERS, registerOfflineProviders, removeDir, waitFor, type HttpResult } from "./helpers.ts";

let dir: string | undefined;
let server: RunningServer;
let port: number;
let stopScheduler: () => void;

before(async () => {
  dir = await bootDaemon();
  await registerOfflineProviders(new MockProvider());
  // a tiny in-memory bundle instead of esbuild: the server only splices file names into the markup
  server = await startServer({
    port: await freePort(45200),
    dev: true,
    ui: {
      get: () => ({ js: Buffer.from("// bundle"), css: Buffer.from("body{}"), jsName: "app.test.js", cssName: "app.test.css", version: 1, chunks: new Map() }),
      stop: async () => undefined,
    },
  });
  port = server.port;
  stopScheduler = startScheduler().close;
});

after(async () => {
  stopScheduler();
  await server.close();
  await removeDir(dir);
});

/* ── local shorthands ── */

const json = (extra: Record<string, string> = {}): Record<string, string> => ({ ...JSON_HEADERS, ...extra });
const call = (method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<HttpResult> => http(port, method, path, opts);
const send = (path: string, body: unknown, headers: Record<string, string> = json()): Promise<HttpResult> => call("POST", path, { headers, body: JSON.stringify(body) });

interface ErrBody { error: { code: string; message: string } }
const errCode = (r: HttpResult): string => (r.json as ErrBody)?.error?.code ?? "";
const bodyCode = (r: { body: unknown }): string => (r.body as ErrBody)?.error?.code ?? "";

/** Polls the messages endpoint until the visible thread ends with a settled assistant answer. */
async function settled(sessionId: string): Promise<MessagesPage> {
  const page: { last?: MessagesPage } = {};
  await waitFor(async () => {
    const r = await api<MessagesPage>(port, "GET", `/api/sessions/${sessionId}/messages`);
    if (r.status === 200) page.last = r.body;
    const m = page.last?.messages.at(-1);
    return !!m && m.role === "assistant" && m.status !== "streaming";
  }, 15_000, "the answer to settle");
  return page.last!;
}

/** Reads the SSE stream for `ms`, then drops the connection and parses the frames that arrived. */
function sse(path: string, ms: number, extraHeaders: Record<string, string> = {}): Promise<{ status: number; contentType: string; frames: Array<{ id: string; event: string; data: string }> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path, headers: { accept: "text/event-stream", ...extraHeaders } }, (res) => {
      let buf = "";
      const frames: Array<{ id: string; event: string; data: string }> = [];
      res.on("data", (c: Buffer) => {
        buf += c.toString("utf8");
        for (;;) {
          const end = buf.indexOf("\n\n");
          if (end < 0) break;
          const block = buf.slice(0, end);
          buf = buf.slice(end + 2);
          const f = { id: "", event: "message", data: "" };
          for (const line of block.split("\n")) {
            if (line.startsWith(":")) continue;
            const i = line.indexOf(":");
            const k = i < 0 ? line : line.slice(0, i);
            const v = i < 0 ? "" : line.slice(i + 1).trimStart();
            if (k === "id") f.id = v;
            else if (k === "event") f.event = v;
            else if (k === "data") f.data += v;
          }
          if (f.data) frames.push(f);
        }
      });
      res.on("error", () => undefined); // we destroy the request below
      setTimeout(() => {
        const out = { status: res.statusCode ?? 0, contentType: String(res.headers["content-type"] ?? ""), frames };
        req.destroy();
        resolve(out);
      }, ms);
    });
    req.on("error", () => undefined);
    req.end();
  });
}

/* ── the request firewall ── */

test("mutations need the custom request header, a same-origin Origin and JSON", async () => {
  const body = JSON.stringify({ kind: "chat", agentId: "agent_assistant" });
  // no custom header
  const noHeader = await call("POST", "/api/sessions", { headers: { "content-type": "application/json" }, body });
  assert.equal(noHeader.status, 403);
  assert.equal(errCode(noHeader), "forbidden");
  // a foreign Origin (what a malicious page sends) is refused even with the header
  const foreign = await send("/api/sessions", { kind: "chat", agentId: "agent_assistant" }, json({ origin: "http://evil.example" }));
  assert.equal(foreign.status, 403);
  // the app's own Origin passes
  const own = await send("/api/sessions", { kind: "chat", agentId: "agent_assistant" }, json({ origin: `http://127.0.0.1:${port}` }));
  assert.equal(own.status, 200);
  // JSON content type is required for mutations (except provider routes and DELETE)
  const text = await call("POST", "/api/sessions", { headers: { "x-glasshouse-request": "1", "content-type": "text/plain" }, body });
  assert.equal(text.status, 415);
  assert.equal(errCode(text), "unsupported-media-type");
  const providersPut = await call("PUT", "/api/providers/mock/config", { headers: { "x-glasshouse-request": "1" }, body: JSON.stringify({ model: "mock-1" }) });
  assert.equal(providersPut.status, 200);
  const del = await call("DELETE", "/api/sessions/s_nope", { headers: { "x-glasshouse-request": "1" } });
  assert.equal(del.status, 200);
  // GETs are free of all of this
  assert.equal((await call("GET", "/api/state")).status, 200);
});

test("an unknown Host is refused (DNS-rebinding defence), localhost works", async () => {
  const evil = await call("GET", "/api/health", { headers: { host: "evil.example" } });
  assert.equal(evil.status, 403);
  assert.equal(errCode(evil), "forbidden");
  const local = await call("GET", "/api/health", { headers: { host: `localhost:${port}` } });
  assert.equal(local.status, 200);
  assert.equal((local.json as { app?: string }).app, "glasshouse");
});

test("the event stream wants text/event-stream, unknown routes 404", async () => {
  const plain = await call("GET", "/api/events");
  assert.equal(plain.status, 406);
  assert.equal(errCode(plain), "unsupported");
  const noRoute = await call("GET", "/api/nope");
  assert.equal(noRoute.status, 404);
  assert.equal(errCode(noRoute), "not-found");
  const outside = await call("GET", "/nope");
  assert.equal(outside.status, 404);
});

/* ── validation ── */

test("validation errors are 400; store errors keep their code, malformed JSON is bad-request", async () => {
  const noAgent = await send("/api/sessions", { kind: "chat" });
  assert.equal(noAgent.status, 400);
  const smallRoom = await send("/api/sessions", { kind: "room", memberIds: ["agent_assistant"] });
  assert.equal(smallRoom.status, 400);
  const badId = await send("/api/sessions/agent%20x/messages", { text: "привет" });
  assert.equal(badId.status, 400);
  const longText = await send("/api/sessions/s_x/messages", { text: "x".repeat(60_001) });
  assert.equal(longText.status, 400);
  const badJson = await call("POST", "/api/sessions", { headers: json(), body: "{oops" });
  assert.equal(badJson.status, 400);
  assert.equal(errCode(badJson), "bad-request");
  const noSession = await send("/api/sessions/s_nope/messages", { text: "привет" });
  assert.equal(noSession.status, 400);
  assert.equal(errCode(noSession), "session");
  const unknownApproval = await send("/api/approvals/ap_nope", { behavior: "deny", message: "нет" });
  assert.equal(unknownApproval.status, 404);
  assert.equal(errCode(unknownApproval), "not-found");
});

test("validation HttpErrors keep their specific code (validation, not bad-request)", async () => {
  const noAgent = await send("/api/sessions", { kind: "chat" });
  assert.equal(noAgent.status, 400);
  assert.equal(errCode(noAgent), "validation");
  const badId = await send("/api/sessions/agent%20x/messages", { text: "привет" });
  assert.equal(errCode(badId), "validation");
  const longText = await send("/api/sessions/s_x/messages", { text: "x".repeat(60_001) });
  assert.equal(errCode(longText), "validation");
  const badJson = await call("POST", "/api/sessions", { headers: json(), body: "{oops" });
  assert.equal(errCode(badJson), "bad-request", "a malformed body is the one honest bad-request");
});

/* ── sessions: CRUD and the untitled inbox ── */

test("session CRUD: create, patch, empty messages page with branches, delete", async () => {
  const created = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant", title: "Проект" });
  assert.equal(created.status, 200);
  const s = created.body.session;
  assert.equal(s.kind, "chat");
  assert.equal(s.head, null);

  const patched = await api<{ session: Session }>(port, "PATCH", `/api/sessions/${s.id}`, { title: "Проект Х", pinned: true });
  assert.equal(patched.body.session.title, "Проект Х");
  assert.equal(patched.body.session.pinned, true);
  const badPatch = await api(port, "PATCH", `/api/sessions/${s.id}`, { pinned: "да" });
  assert.equal(badPatch.status, 400);

  const page = await api<MessagesPage>(port, "GET", `/api/sessions/${s.id}/messages`);
  assert.equal(page.status, 200);
  assert.deepEqual(page.body.branches, {});
  assert.deepEqual(page.body.messages, []);

  const del = await api(port, "DELETE", `/api/sessions/${s.id}`);
  assert.equal(del.status, 200);
  const gone = await api(port, "GET", `/api/sessions/${s.id}/messages`);
  assert.equal(gone.status, 400);
  assert.equal(bodyCode(gone), "session");
});

test("a chat without a title is the agent's inbox: the second request reuses it", async () => {
  const first = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant" });
  const second = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant" });
  assert.equal(second.body.session.id, first.body.session.id);
  // a titled chat is always new
  const titled = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant", title: "Разовое" });
  assert.notEqual(titled.body.session.id, first.body.session.id);
  await api(port, "DELETE", `/api/sessions/${titled.body.session.id}`);
});

test("send → answer; a stale expectedParent is a 409 conflict", async () => {
  const created = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant", title: "Конфликты" });
  const s = created.body.session.id;
  const first = await api<{ message: { id: string }; queued: number }>(port, "POST", `/api/sessions/${s}/messages`, { text: "вопрос раз" });
  assert.equal(first.status, 200);
  assert.ok(first.body.queued >= 1, "the busy run is reported");
  const page = await settled(s);
  const user = page.messages[0]!;
  const answer = page.messages[1]!;
  assert.equal(answer.parentId, user.id);
  assert.ok(page.messages.every((m) => m.status === "done"));

  // the client saw an older head → the daemon refuses instead of silently re-pointing the thread
  const stale = await api(port, "POST", `/api/sessions/${s}/messages`, { text: "не туда", expectedParent: "m_stale" });
  assert.equal(stale.status, 409);
  assert.equal(bodyCode(stale), "conflict");
  // the head the client really saw is accepted
  const ok = await api<{ message: { id: string } }>(port, "POST", `/api/sessions/${s}/messages`, { text: "туда", expectedParent: answer.id });
  assert.equal(ok.status, 200);
  await settled(s);
});

test("a stale expectedParent is a 409 conflict", async () => {
  const created = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant", title: "Ветер" });
  const s = created.body.session.id;
  await api(port, "POST", `/api/sessions/${s}/messages`, { text: "вопрос" });
  await settled(s);
  const page = await api<MessagesPage>(port, "GET", `/api/sessions/${s}/messages`);
  const answer = page.body.messages[1]!;
  const stale = await api(port, "POST", `/api/sessions/${s}/messages`, { text: "не туда", expectedParent: "m_stale" });
  assert.equal(stale.status, 409);
  assert.equal(bodyCode(stale), "conflict");
  const ok = await api(port, "POST", `/api/sessions/${s}/messages`, { text: "туда", expectedParent: answer.id });
  assert.equal(ok.status, 200);
  await settled(s);
});

/* ── SSE replay ── */

test("the event stream replays with Last-Event-ID (header or ?since=) and keeps ids increasing", async () => {
  const created = await api<{ session: Session }>(port, "POST", "/api/sessions", { kind: "chat", agentId: "agent_assistant", title: "Стрим" });
  const s = created.body.session.id;
  await api(port, "POST", `/api/sessions/${s}/messages`, { text: "покажи пример" });

  // the replay from the very beginning covers everything the daemon has emitted so far
  const first = await sse("/api/events", 700, { "last-event-id": "0" });
  assert.equal(first.status, 200);
  assert.ok(first.contentType.startsWith("text/event-stream"));
  assert.ok(first.frames.length > 0, "the replay contains the events so far");
  const ids = first.frames.map((f) => Number(f.id));
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i]! > ids[i - 1]!, "ids strictly increase");
  assert.ok(first.frames.every((f) => JSON.parse(f.data)), "every frame carries a JSON payload");
  const lastId = ids.at(-1)!;
  await settled(s);

  // a reconnect never repeats an event; a fresh run guarantees there is something new to see
  await api(port, "POST", `/api/sessions/${s}/messages`, { text: "ещё пример" });
  const viaHeader = await sse("/api/events", 600, { "last-event-id": String(lastId) });
  assert.ok(viaHeader.frames.length > 0, "new events arrive after the reconnect");
  for (const f of viaHeader.frames) assert.ok(Number(f.id) > lastId, `id ${f.id} must be after ${lastId}`);
  // the pre-EventSource fallback uses a query parameter
  await api(port, "POST", `/api/sessions/${s}/messages`, { text: "и ещё" });
  const viaQuery = await sse(`/api/events?since=${lastId}`, 600);
  assert.ok(viaQuery.frames.length > 0);
  for (const f of viaQuery.frames) assert.ok(Number(f.id) > lastId);
  await settled(s);
});

/* ── agents ── */

test("agent CRUD: create, patch, card export, import downgrades risky permissions, delete", async () => {
  const created = await api<Agent>(port, "POST", "/api/agents", { name: "Апифаль" });
  assert.equal(created.status, 200);
  const a = created.body;
  assert.equal(a.name, "Апифаль");

  const renamed = await api<Agent>(port, "PATCH", `/api/agents/${a.id}`, { name: "Апифаль II", role: "пчела" });
  assert.equal(renamed.body.name, "Апифаль II");

  const card = await api<Record<string, unknown>>(port, "GET", `/api/agents/${a.id}/card`);
  assert.equal(card.status, 200);
  assert.equal(card.body.format, "glasshouse.agent");
  assert.equal((card.body.identity as { name: string }).name, "Апифаль II");

  // an imported card never grants itself rights: allow becomes ask, web falls back to the app default
  const imported = await api<Agent>(port, "POST", "/api/agents/import", {
    format: "glasshouse.agent",
    version: 1,
    identity: { name: "Гость из карточки" },
    permissions: { tools: { exec: { mode: "allow" }, files: { mode: "allow", write: true }, browser: { mode: "deny" }, webSearch: "deny" } },
  });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.permissions, { files: "ask", exec: "ask", browser: "deny", web: "deny" });

  const unknownCard = await api(port, "GET", "/api/agents/agent_nope/card");
  assert.equal(unknownCard.status, 404);
  const badImport = await api(port, "POST", "/api/agents/import", { format: "other" });
  assert.equal(badImport.status, 400);

  for (const id of [a.id, imported.body.id]) assert.equal((await api(port, "DELETE", `/api/agents/${id}`)).status, 200);
  assert.equal((await api(port, "GET", `/api/agents/${a.id}/card`)).status, 404);
});

test("approval inbox isolates simultaneous provider requests and remembers the decision", async () => {
  const a = await api<{ session: Session }>(port, "POST", "/api/sessions", { agentId: "agent_assistant", title: "Review A" });
  const b = await api<{ session: Session }>(port, "POST", "/api/sessions", { agentId: "agent_assistant", title: "Review B" });
  const aId = a.body.session.id;
  const bId = b.body.session.id;
  await Promise.all([aId, bId].map((id) => send(`/api/sessions/${id}/messages`, { text: "/demo-approval" })));

  const state = await api<StateSnapshot>(port, "GET", "/api/state");
  const first = state.body.pendingApprovals.find((approval) => approval.sessionId === aId)!;
  const second = state.body.pendingApprovals.find((approval) => approval.sessionId === bId)!;
  assert.ok(first && second);
  assert.notEqual(first.id, second.id);
  assert.equal((await send(`/api/approvals/${first.id}`, { behavior: "allow", scope: "always" })).status, 400);
  assert.equal((await send(`/api/approvals/${first.id}`, { behavior: "allow", scope: "once" })).status, 200);
  assert.equal((await send(`/api/approvals/${first.id}`, { behavior: "deny" })).status, 404);
  const after = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.deepEqual(after.body.pendingApprovals.map((approval) => approval.id), [second.id]);
  assert.equal((await send(`/api/approvals/${second.id}`, { behavior: "deny" })).status, 200);

  const [allowed, denied] = await Promise.all([settled(aId), settled(bId)]);
  assert.equal(allowed.messages.at(-1)?.parts.find((part) => part.type === "approval")?.state, "allowed");
  assert.equal(denied.messages.at(-1)?.parts.find((part) => part.type === "approval")?.state, "denied");
});

/* ── providers ── */

test("provider routes: list, config validation, and the key lives in the file secret store", async () => {
  const list = await api<Array<{ id: string; status: string }>>(port, "GET", "/api/providers");
  assert.equal(list.status, 200);
  const mock = list.body.find((p) => p.id === "mock");
  assert.equal(mock?.status, "ok");

  const unknown = await api(port, "PUT", "/api/providers/ghost/config", { baseUrl: "https://x.example" });
  assert.equal(unknown.status, 404);

  const insecure = await api(port, "PUT", "/api/providers/custom/config", { baseUrl: "http://api.example.com/v1" });
  assert.equal(insecure.status, 400);
  assert.equal((await api(port, "PUT", "/api/providers/custom/config", { baseUrl: "http://127.0.0.1:1234/v1" })).status, 200, "http is fine for localhost");
  assert.equal((await api(port, "PUT", "/api/providers/custom/config", { baseUrl: "https://api.example.com/v1", model: "viz-1" })).status, 200);
  const state = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.equal(state.body.providers.find((p) => p.id === "custom")?.baseUrl, "https://api.example.com/v1");

  // the key is stored through the secret store (the file store in tests), never returned
  const setKey = await api<{ hasKey: boolean }>(port, "PUT", "/api/providers/openai/key", { key: "  sk-test-123  " });
  assert.equal(setKey.status, 200);
  assert.equal(setKey.body.hasKey, true);
  assert.equal((await api<{ hasKey: boolean }>(port, "GET", "/api/providers/openai/has-key")).body.hasKey, true);
  const stored = JSON.parse(readFileSync(paths.secretsFile(), "utf8")) as Record<string, string>;
  assert.equal(stored.openai, "sk-test-123");
  assert.equal(JSON.stringify(state.body).includes("sk-test-123"), false, "no key in the state snapshot");
  assert.equal((await api<{ hasKey: boolean }>(port, "DELETE", "/api/providers/openai/key")).status, 200);
  assert.equal((await api<{ hasKey: boolean }>(port, "GET", "/api/providers/openai/has-key")).body.hasKey, false);
  assert.equal((await api(port, "PUT", "/api/providers/ghost/key", { key: "x" })).status, 404);
});

/* ── skills ── */

test("skills: create from fields or markdown, delete by id, bundled ones survive", async () => {
  const beforeList = await api<StateSnapshot>(port, "GET", "/api/state");
  const builtinIds = beforeList.body.skills.filter((x) => x.source === "builtin").map((x) => x.id);

  const made = await api<{ id: string; source: string }>(port, "POST", "/api/skills", { name: "log-parse", description: "читает логи", body: "Сначала хвост, потом выводы." });
  assert.equal(made.status, 200);
  assert.equal(made.body.id, "log-parse");
  assert.equal(made.body.source, "custom");
  const withMarkdown = await api<{ id: string }>(port, "POST", "/api/skills", { markdown: "---\nname: logs-two\ndescription: вторая\n---\n\nТело навыка." });
  assert.equal(withMarkdown.status, 200);
  const noName = await api(port, "POST", "/api/skills", { description: "без имени", body: "тело" });
  assert.equal(noName.status, 400);

  const midList = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.ok(midList.body.skills.some((x) => x.id === made.body.id));
  const fresh = midList.body.skills.filter((x) => beforeList.body.skills.every((b) => b.id !== x.id)).map((x) => x.id).sort();
  assert.deepEqual(fresh, [made.body.id, withMarkdown.body.id].sort());

  assert.equal((await api(port, "DELETE", `/api/skills/${made.body.id}`)).status, 200);
  assert.equal((await api(port, "DELETE", `/api/skills/${withMarkdown.body.id}`)).status, 200);
  const finalList = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.equal(finalList.body.skills.some((x) => x.id === made.body.id), false);
  // a bundled skill ignores deletion
  assert.equal((await api(port, "DELETE", `/api/skills/${builtinIds[0]}`)).status, 200);
  assert.ok((await api<StateSnapshot>(port, "GET", "/api/state")).body.skills.some((x) => x.id === builtinIds[0]));
});

/* ── settings and onboarding ── */

test("settings validation ignores junk; onboarding has its own route", async () => {
  const state0 = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.equal(state0.body.onboarded, false);
  assert.ok(state0.body.app.artifactOrigin.startsWith("http://127.0.0.1:"), "the state names the artifact origin");
  assert.notEqual(state0.body.app.artifactOrigin, `http://127.0.0.1:${port}`, "artifacts live on their own port");

  const dark = await api<{ settings: Settings }>(port, "PATCH", "/api/settings", { theme: "dark", fontSize: "L" });
  assert.equal(dark.body.settings.theme, "dark");
  assert.equal(dark.body.settings.fontSize, "L");
  const junk = await api<{ settings: Settings }>(port, "PATCH", "/api/settings", { theme: "неон", fontSize: "XXL", bubbleRadius: 9999, onboardingDone: true });
  assert.equal(junk.status, 200);
  assert.equal(junk.body.settings.theme, "dark", "an unknown theme is ignored");
  assert.equal(junk.body.settings.fontSize, "L", "an unknown size is ignored");
  assert.equal(junk.body.settings.bubbleRadius, 28, "the radius is clamped");
  assert.equal((await api<StateSnapshot>(port, "GET", "/api/state")).body.onboarded, false, "onboardingDone is not a settings key anymore");

  assert.equal((await api(port, "POST", "/api/onboarding")).status, 200);
  assert.equal((await api<StateSnapshot>(port, "GET", "/api/state")).body.onboarded, true);
});

/* ── static UI smoke (same server) ── */

test("the UI page and favicon are served with the security headers on every response", async () => {
  const page = await call("GET", "/");
  assert.equal(page.status, 200);
  assert.ok(page.headers["content-type"]!.startsWith("text/html"));
  assert.ok(page.text.includes("/assets/app.test.js"));
  const favicon = await call("GET", "/favicon.svg");
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers["content-type"], "image/svg+xml");
  for (const r of [page, favicon, await call("GET", "/api/health")]) {
    assert.match(String(r.headers["content-security-policy"]), /^default-src 'self'/);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["referrer-policy"], "no-referrer");
    assert.equal(r.headers["x-frame-options"], "DENY");
  }
});


test("portable card round-trips without private settings and starts in chat-only mode", async () => {
  const source = await api<Agent>(port, "POST", "/api/agents", {
    name: "Portable profile", role: "Reviews notes", persona: "Find the main point.", providerId: "private-gateway",
    memory: { enabled: true, facts: ["PRIVATE-FACT"] }, permissions: { files: "allow", exec: "allow" },
  });
  const path = `/api/agents/${source.body.id}/share`;
  const card = (await api<SharedCard>(port, "GET", path)).body;
  assert.match(card.code, /^GH3-/);
  assert.ok(card.qrModules && card.qrModules <= 61);
  assert.match(card.qr ?? "", /^data:image\/gif;base64,/);
  assert.equal(card.installs, 0);
  assert.equal(card.finish, "chrome");
  assert.match(card.number, /^[0-9A-F]{8}$/);
  assert.equal(JSON.stringify(card.card).includes("PRIVATE-FACT"), false);
  assert.equal((await api(port, "POST", path, {})).status, 404);
  assert.equal((await api<SharedCard>(port, "GET", path)).body.number, card.number);
  const preview = await api<CardPreview>(port, "POST", "/api/agents/card-preview", card.code);
  assert.equal(preview.body.instructions, "Find the main point.");
  assert.equal(preview.body.number, card.number);
  assert.equal((await api(port, "POST", "/api/agents/card-preview", "GH1-obviously-invalid")).status, 400);
  assert.equal((await api(port, "POST", "/api/agents/card-preview", "GH2-UN!SUPPORTED")).status, 400);
  const oldPearl = { ...card.card as AgentCard, meta: { portable: true, finish: "pearl" } };
  const restored = await api<CardPreview>(port, "POST", "/api/agents/card-preview", oldPearl);
  assert.equal(restored.body.finish, "chrome");
  assert.equal(restored.body.number, card.number);
  const legacy = "GH1-" + deflateRawSync(JSON.stringify(card.card)).toString("base64url");
  for (const input of [card.code, card.card, legacy]) {
    const imported = await api<Agent>(port, "POST", "/api/agents/import", input);
    assert.equal(imported.body.accessMode, "chat");
    assert.equal(imported.body.providerId, undefined);
    assert.deepEqual(imported.body.memory, { enabled: false, facts: [] });
    assert.ok(Object.values(imported.body.permissions).every((permission) => permission === "deny"));
  }
});

test("Obsidian unlocks with five distinct signed installations of the same card", async () => {
  const source = await api<Agent>(port, "POST", "/api/agents", { name: "Shared profile" });
  const path = `/api/agents/${source.body.id}/share`;
  const first = (await api<SharedCard>(port, "GET", path)).body;
  const tracking = (first.card as AgentCard).meta.source;
  assert.ok(tracking);
  const own = await api<Agent & { installReceipt: string }>(port, "POST", "/api/agents/import", first.code);
  const confirm = (receipt: string) => api<SharedCard>(port, "POST", path + "/confirm", { receipt });
  assert.match(own.body.installReceipt, /^GHR1\./);
  assert.equal((await confirm(own.body.installReceipt)).status, 400);
  assert.equal((await api<SharedCard>(port, "GET", `/api/agents/${own.body.id}/share`)).body.installReceipt, own.body.installReceipt);

  let fifth: SharedCard | undefined;
  for (let index = 1; index <= 5; index++) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const body: string = `GHR1.${tracking}.${publicKey.export({ format: "der", type: "spki" }).toString("base64url")}`;
    const receipt: string = body + "." + sign(null, Buffer.from(body), privateKey).toString("base64url");
    assert.equal((await confirm(receipt.replace(tracking, "A".repeat(20)))).status, 400);
    assert.equal((await confirm(receipt.slice(0, -1))).status, 400);
    const recorded = await confirm(receipt);
    assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
    assert.equal(recorded.body.installs, index);
    assert.equal(recorded.body.finish, index < 5 ? "chrome" : "obsidian");
    assert.equal((await confirm(receipt)).body.installs, index);
    fifth = recorded.body;
  }
  assert.equal(fifth?.number, first.number);
  assert.equal((await api<CardPreview>(port, "POST", "/api/agents/card-preview", fifth?.code)).body.finish, "obsidian");
});

test("schedule can run its own chat and pause without deleting its result", async () => {
  const body = { agentId: "agent_assistant", title: "Scheduled digest", prompt: "Give me a digest.", schedule: { kind: "interval", everyMin: 15 } };
  const invalid = await api(port, "POST", "/api/routines", { ...body, schedule: { kind: "interval", everyMin: 1 } });
  assert.equal(invalid.status, 400);
  const created = await api<Routine>(port, "POST", "/api/routines", body);
  assert.equal(created.body.enabled, true);
  const path = `/api/routines/${created.body.id}`;
  const run = await api<RoutineRun>(port, "POST", path + "/run", {});
  assert.equal(run.body.status, "running");
  assert.equal((await api(port, "POST", path + "/run", {})).status, 400);
  const page = await settled(run.body.sessionId!);
  assert.equal(page.messages[0]?.origin, "automation");
  const state = await api<StateSnapshot>(port, "GET", "/api/state");
  assert.equal(state.body.routineRuns.find((item) => item.id === run.body.id)?.status, "ok");
  const paused = await api<Routine>(port, "PATCH", path, { enabled: false });
  assert.equal(paused.body.enabled, false);
  assert.equal(paused.body.nextRunAt, undefined);
});