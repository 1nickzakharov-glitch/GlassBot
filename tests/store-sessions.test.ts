// src/daemon/store/sessions.ts: the append-only JSONL log, branching, search and recovery.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { join } from "node:path";
import { paths } from "../src/daemon/paths.ts";
import {
  SessionConflict,
  SessionError,
  appendMessage,
  childrenOf,
  createSession,
  deleteSession,
  findSession,
  forgetMessage,
  getSession,
  getMessage,
  leafBelow,
  listSessions,
  loadSessions,
  patchMessage,
  searchMessages,
  setFocus,
  setHead,
  storageStats,
  textOf,
  threadOf,
  touchSession,
  updateSession,
} from "../src/daemon/store/sessions.ts";
import type { Message, Part, Session } from "../src/shared/types.ts";
import { bootDaemon, removeDir, runNode, tsUrl, waitFor } from "./helpers.ts";

let dir: string | undefined;

before(async () => {
  dir = await bootDaemon();
});

after(async () => {
  setFocus(null);
  await removeDir(dir);
});

/* ── fixtures ── */

let clock = 1_700_000_000_000;

/** A message with a deterministic, strictly increasing createdAt (siblings sort by it). */
function msg(sessionId: string, id: string, parentId: string | null, role: Message["role"], text = `текст ${id}`, extra: Partial<Message> = {}): Message {
  clock += 1000;
  return { id, sessionId, parentId, role, parts: [{ type: "text", text }], status: "done", createdAt: clock, ...extra };
}

const ids = (sessionId: string): string[] => threadOf(sessionId).map((m) => m.id);
/** The live object holds `key: undefined`; the log (JSON) does not. Compare what would be persisted. */
const asPersisted = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const chat = (title?: string): Session => createSession({ kind: "chat", agentId: "agent_assistant", title });

/* the on-disk format: one JSON object per line */
type LogOp = { op: "meta"; s: Session } | { op: "add"; m: Message } | { op: "patch"; id: string; p: Partial<Message> } | { op: "del"; id: string };
interface Log {
  lines: string[];
  ops: LogOp[];
}

async function readLog(sessionId: string): Promise<Log> {
  let text: string;
  try { text = await readFile(paths.session(sessionId), "utf8"); } catch { return { lines: [], ops: [] }; }
  const lines = text.split("\n").filter((l) => l.trim());
  return { lines, ops: lines.map((l) => JSON.parse(l) as LogOp) };
}

/** A tiny reducer written here on purpose: it knows the format, not the store's implementation. */
function replay(ops: LogOp[]): { session: Session | null; messages: Map<string, Message> } {
  let session: Session | null = null;
  const messages = new Map<string, Message>();
  for (const op of ops) {
    if (op.op === "meta") session = { ...op.s };
    else if (op.op === "add") messages.set(op.m.id, structuredClone(op.m));
    else if (op.op === "patch") {
      const cur = messages.get(op.id);
      if (cur) Object.assign(cur, op.p);
    } else messages.delete(op.id);
  }
  return { session, messages };
}

function replayedThread(state: { session: Session | null; messages: Map<string, Message> }): Message[] {
  const out: Message[] = [];
  let cur: string | null | undefined = state.session?.head;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    const m = state.messages.get(cur);
    if (!m) break;
    seen.add(cur);
    out.push(m);
    cur = m.parentId;
  }
  return out.reverse();
}

async function waitForLog(sessionId: string, done: (log: Log) => boolean, what: string): Promise<Log> {
  let log: Log = { lines: [], ops: [] };
  await waitFor(async () => { log = await readLog(sessionId); return done(log); }, 8000, what);
  return log;
}

const hasLineCount = (n: number) => (log: Log): boolean => log.lines.length >= n;

/* ── sessions ── */

test("createSession: the new session is listed and starts empty", () => {
  const s = chat("Разговор");
  assert.match(s.id, /^s_[a-z0-9]+$/);
  assert.ok(listSessions().some((x) => x.id === s.id));
  assert.equal(getSession(s.id).id, s.id);
  assert.equal(findSession(s.id)?.id, s.id);
  assert.equal(findSession(null), undefined);
  assert.deepEqual(threadOf(s.id), []);
  assert.equal(s.head, null);
  assert.equal(s.unread, 0);
  assert.equal(s.pinned, false);
  assert.equal(s.kind, "chat");
  assert.equal(s.agentId, "agent_assistant");
  assert.equal(s.title, "Разговор");
  assert.equal(s.createdAt, s.updatedAt);
  assert.deepEqual(childrenOf(s.id, null), []);

  const room = createSession({ kind: "room", memberIds: ["agent_assistant", "agent_engineer"] });
  assert.equal(room.kind, "room");
  assert.deepEqual(room.memberIds, ["agent_assistant", "agent_engineer"]);
  assert.equal(room.agentId, undefined);
  assert.equal(room.title, undefined);
  assert.notEqual(room.id, s.id);

  assert.throws(() => getSession("s_nope"), SessionError);
  assert.throws(() => updateSession("s_nope", { title: "x" }), SessionError);
});

test("listSessions: pinned first, then the most recently updated", () => {
  const a = chat("A");
  const b = chat("B");
  const c = chat("C");
  const start = Math.max(a.createdAt, b.createdAt, c.createdAt);
  touchSession(a.id, { at: start + 3 });
  touchSession(b.id, { at: start + 2 });
  touchSession(c.id, { at: start + 1 });
  const recent = [a.id, b.id, c.id];
  const order = (): string[] => listSessions().map((s) => s.id);
  const position = (id: string): number => order().indexOf(id);
  try {
    assert.ok(position(a.id) < position(b.id) && position(b.id) < position(c.id), order().join(","));
    updateSession(c.id, { pinned: true });
    assert.ok(position(c.id) < position(a.id), "a pinned session jumps to the top");
    updateSession(c.id, { pinned: false });
    assert.ok(position(c.id) > position(b.id));
    assert.equal(listSessions().filter((s) => recent.includes(s.id)).length, 3);
  } finally {
    for (const id of recent) void deleteSession(id);
  }
});

test("updateSession: title, pin, members and workspace are kept on the session object", () => {
  const s = chat("Старый заголовок");
  const live = getSession(s.id);
  const next = updateSession(s.id, { title: "Новый", pinned: true, memberIds: ["x"], workspace: "/tmp/w" });
  assert.equal(next, live, "the same object the store keeps");
  assert.equal(getSession(s.id).title, "Новый");
  assert.equal(getSession(s.id).pinned, true);
  assert.deepEqual(getSession(s.id).memberIds, ["x"]);
  assert.equal(getSession(s.id).workspace, "/tmp/w");
});

test("appendMessage + threadOf: the visible thread runs root → head in order", () => {
  const s = chat();
  const u1 = msg(s.id, "u1", null, "user", "первый вопрос");
  const a1 = msg(s.id, "a1", "u1", "assistant", "первый ответ");
  const u2 = msg(s.id, "u2", "a1", "user", "второй вопрос");
  for (const m of [u1, a1, u2]) assert.equal(appendMessage(s.id, m), m);
  try {
    assert.deepEqual(ids(s.id), ["u1", "a1", "u2"]);
    assert.equal(getSession(s.id).head, "u2");
    assert.equal(getMessage(s.id, "a1"), a1, "the store keeps the very object");
    assert.equal(getMessage(s.id, "nope"), undefined);
    assert.equal(textOf(a1), "первый ответ");
    assert.equal(textOf(undefined), "");
    assert.equal(textOf({ ...a1, parts: [{ type: "reasoning", text: "…" }] }), "", "only text parts count");
    assert.deepEqual(storageStats().messages >= 3, true);
  } finally {
    void deleteSession(s.id);
  }
  assert.throws(() => appendMessage("s_nope", msg("s_nope", "x", null, "user")), SessionError);
  assert.throws(() => appendMessage("../escape", msg("../escape", "x", null, "user")), SessionError, "the id never leaves the sessions directory");
});

test("branching: siblings, switching the head back and forth, childrenOf and leafBelow", () => {
  const s = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user");
    const a1 = msg(s.id, "a1", "u1", "assistant", "ответ A");
    const b1 = msg(s.id, "b1", "u1", "assistant", "ответ B");
    appendMessage(s.id, u1);
    appendMessage(s.id, a1);
    assert.deepEqual(ids(s.id), ["u1", "a1"]);

    // a sibling answer: same parent, the thread now shows B
    appendMessage(s.id, b1);
    assert.deepEqual(ids(s.id), ["u1", "b1"]);
    assert.deepEqual(childrenOf(s.id, "u1").map((m) => m.id), ["a1", "b1"], "oldest first");
    assert.deepEqual(childrenOf(s.id, null).map((m) => m.id), ["u1"]);
    assert.deepEqual(childrenOf(s.id, "a1"), []);
    // both answers are still there
    assert.equal(getMessage(s.id, "a1")!.parts[0]!.type === "text" && (getMessage(s.id, "a1")!.parts[0] as { text: string }).text, "ответ A");

    // back to A, then to B again
    setHead(s.id, "a1");
    assert.deepEqual(ids(s.id), ["u1", "a1"]);
    setHead(s.id, "b1");
    assert.deepEqual(ids(s.id), ["u1", "b1"]);
    setHead(s.id, "a1");
    assert.equal(getSession(s.id).head, "a1");

    // continue branch B: u → a
    const c1 = msg(s.id, "c1", "b1", "user", "вопрос в ветке B");
    const d1 = msg(s.id, "d1", "c1", "assistant", "ответ в ветке B");
    appendMessage(s.id, c1);
    appendMessage(s.id, d1);
    assert.equal(leafBelow(s.id, "b1"), "d1", "the leaf of the branch starting at b1");
    assert.equal(leafBelow(s.id, "u1"), "d1", "follows the newest child at every level");
    assert.equal(leafBelow(s.id, "d1"), "d1");

    // switching to the B branch lands on its leaf, not on its first message
    setHead(s.id, "a1");
    assert.deepEqual(ids(s.id), ["u1", "a1"]);
    setHead(s.id, "b1");
    assert.deepEqual(ids(s.id), ["u1", "b1", "c1", "d1"]);

    // a second answer under c1 becomes the branch leaf (newest sibling wins)
    const d2 = msg(s.id, "d2", "c1", "assistant", "другой ответ в ветке B");
    appendMessage(s.id, d2);
    assert.equal(leafBelow(s.id, "c1"), "d2");
    setHead(s.id, "u1");
    assert.equal(getSession(s.id).head, "d2");
    assert.deepEqual(ids(s.id), ["u1", "b1", "c1", "d2"]);

    // children of a leaf are empty; system messages are skipped when looking for the leaf
    appendMessage(s.id, msg(s.id, "sys", "d2", "system", "служебное"));
    assert.equal(leafBelow(s.id, "d2"), "d2");
    assert.equal(childrenOf(s.id, "d2").length, 1);

    // the head of an unknown session is ignored
    setHead("s_nope", "a1");
    assert.deepEqual(childrenOf("s_nope", null), []);
    assert.deepEqual(threadOf("s_nope"), []);
  } finally {
    void deleteSession(s.id);
  }
});

test("persistence: the JSONL log replays (with a reducer written here) to exactly the in-memory thread", async () => {
  const s = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user", "вопрос один");
    const a1 = msg(s.id, "a1", "u1", "assistant", "ответ один");
    const b1 = msg(s.id, "b1", "u1", "assistant", "ответ два");
    appendMessage(s.id, u1); // meta + add + meta
    appendMessage(s.id, a1); // add + meta
    appendMessage(s.id, b1); // add + meta
    setHead(s.id, "a1"); // meta
    patchMessage(s.id, "a1", { parts: [{ type: "text", id: "p1", text: "ответ один (обновлён)" }] }); // patch
    touchSession(s.id, { preview: "ответ один (обновлён)" }); // meta
    forgetMessage(s.id, "b1"); // del (not the head: nothing else)
    // 1 + 2 + 2 + 2 + 1 + 1 + 1 + 1 = 11 lines

    const log = await waitForLog(s.id, hasLineCount(11), "11 log lines");
    assert.equal(log.lines.length, 11, "exactly one line per persisted operation");
    assert.equal(log.lines.some((l) => l.includes("\n")), false);
    assert.deepEqual(log.ops.map((o) => o.op), ["meta", "add", "meta", "add", "meta", "add", "meta", "meta", "patch", "meta", "del"]);
    assert.equal(log.ops[0]!.op, "meta");

    const state = replay(log.ops);
    const thread = replayedThread(state);
    assert.deepEqual(thread.map((m) => m.id), ids(s.id));
    assert.deepEqual(thread.map((m) => m.id), ["u1", "a1"]);
    // every visible message, field for field
    assert.deepEqual(thread, threadOf(s.id));
    assert.deepEqual(state.session, asPersisted(getSession(s.id)));
    // the forgotten message is gone, the other sibling is still on disk
    assert.equal(state.messages.has("b1"), false);
    assert.equal(state.messages.size, 2);
    assert.equal((state.messages.get("a1")!.parts[0] as { text: string }).text, "ответ один (обновлён)");
    assert.equal(paths.session(s.id), join(dir!, "sessions", `${s.id}.jsonl`));
  } finally {
    void deleteSession(s.id);
  }
});

test("persistence: the file lands in <data>/sessions and goes away with the session", async () => {
  const s = chat();
  const file = paths.session(s.id);
  await waitForLog(s.id, hasLineCount(1), "the session meta line");
  assert.ok(existsSync(file));
  appendMessage(s.id, msg(s.id, "u1", null, "user"));
  await waitForLog(s.id, hasLineCount(3), "message + meta lines");
  await deleteSession(s.id);
  assert.equal(existsSync(file), false);
  assert.equal(findSession(s.id), undefined);
  assert.deepEqual(threadOf(s.id), []);
  await deleteSession(s.id); // idempotent
});

test("appendMessage: `expectedParent` conflicts when the head moved, passes when it matches", () => {
  const s = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user");
    appendMessage(s.id, u1);
    assert.throws(() => appendMessage(s.id, msg(s.id, "x", u1.id, "assistant"), { expectedParent: "m_stale" }), SessionConflict);
    assert.throws(() => appendMessage(s.id, msg(s.id, "x", u1.id, "assistant"), { expectedParent: null }), SessionConflict, "the thread is no longer empty");
    const conflict = (() => { try { appendMessage(s.id, msg(s.id, "x", u1.id, "assistant"), { expectedParent: "m_stale" }); return undefined; } catch (err) { return err as { code?: string; message?: string }; } })();
    assert.equal(conflict?.code, "conflict");
    assert.match(conflict?.message ?? "", /изменился/i);
    // nothing was stored or moved
    assert.deepEqual(ids(s.id), ["u1"]);
    assert.equal(getMessage(s.id, "x"), undefined);

    // the client saw the real head → fine
    const a1 = msg(s.id, "a1", u1.id, "assistant");
    appendMessage(s.id, a1, { expectedParent: u1.id });
    assert.deepEqual(ids(s.id), ["u1", "a1"]);
  } finally {
    void deleteSession(s.id);
  }
  // an empty thread has the head `null`
  const fresh = chat();
  try {
    appendMessage(fresh.id, msg(fresh.id, "r", null, "user"), { expectedParent: null });
    assert.deepEqual(ids(fresh.id), ["r"]);
  } finally {
    void deleteSession(fresh.id);
  }
});

test("forgetMessage: the head rolls back to its parent, or to the remaining sibling", () => {
  const s = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user");
    const a1 = msg(s.id, "a1", "u1", "assistant", "ответ A");
    const b1 = msg(s.id, "b1", "u1", "assistant", "ответ B");
    for (const m of [u1, a1]) appendMessage(s.id, m);
    forgetMessage(s.id, "a1");
    assert.equal(getSession(s.id).head, "u1", "rolled back to the parent");
    assert.deepEqual(ids(s.id), ["u1"]);
    assert.equal(getMessage(s.id, "a1"), undefined);

    // head whose parent still has another child: that branch becomes visible
    appendMessage(s.id, b1);
    assert.deepEqual(ids(s.id), ["u1", "b1"]);
    forgetMessage(s.id, "b1");
    assert.equal(getSession(s.id).head, "u1");

    // a head deeper in a branch rolls back one step only
    const a2 = msg(s.id, "a2", "u1", "assistant");
    const u2 = msg(s.id, "u2", "a2", "user");
    appendMessage(s.id, a2);
    appendMessage(s.id, u2);
    forgetMessage(s.id, "u2");
    assert.equal(getSession(s.id).head, "a2");
    assert.deepEqual(ids(s.id), ["u1", "a2"]);

    // unknown ids are ignored
    forgetMessage(s.id, "ghost");
    forgetMessage("s_nope", "u1");
    assert.deepEqual(ids(s.id), ["u1", "a2"]);
  } finally {
    void deleteSession(s.id);
  }
});

test("forgetMessage: removing the root falls back to the newest remaining root, then to an empty thread", () => {
  const s = chat();
  try {
    const r1 = msg(s.id, "r1", null, "user", "старый корень");
    appendMessage(s.id, r1);
    const a1 = msg(s.id, "a1", "r1", "assistant");
    appendMessage(s.id, a1);
    const r2 = msg(s.id, "r2", null, "user", "новый корень");
    appendMessage(s.id, r2);
    assert.deepEqual(ids(s.id), ["r2"]);

    // the newest root is the head: fall back to the other root … all the way down its branch
    forgetMessage(s.id, "r2");
    assert.equal(getSession(s.id).head, "a1", "the newest remaining root, at its leaf");
    assert.deepEqual(ids(s.id), ["r1", "a1"]);

    // the last root goes: empty thread
    forgetMessage(s.id, "a1");
    forgetMessage(s.id, "r1");
    assert.equal(getSession(s.id).head, null);
    assert.deepEqual(threadOf(s.id), []);
    assert.equal(getMessage(s.id, "r1"), undefined);
    forgetMessage(s.id, "r1"); // nothing left: no-op
    assert.equal(getSession(s.id).head, null);
  } finally {
    void deleteSession(s.id);
  }
});

test("searchMessages: finds text in the visible thread only", () => {
  const s = chat();
  const other = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user", "Расскажи про альфа-частицы");
    const a1 = msg(s.id, "a1", "u1", "assistant", "Альфа-ответ в первой ветке");
    const b1 = msg(s.id, "b1", "u1", "assistant", "Бета-ответ во второй ветке");
    for (const m of [u1, a1]) appendMessage(s.id, m);
    appendMessage(s.id, b1); // head = b1: the alpha answer is now on a branch switched away from
    appendMessage(other.id, msg(other.id, "o1", null, "user", "альфа в другом чате"));

    const alpha = searchMessages("альфа");
    assert.deepEqual(alpha.map((h) => h.messageId), ["u1", "o1"], "the user message (still visible) and the other chat; not a1");
    assert.deepEqual(alpha[0] && { sessionId: alpha[0].sessionId, role: alpha[0].role, createdAt: alpha[0].createdAt }, { sessionId: s.id, role: "user", createdAt: u1.createdAt });
    assert.ok(alpha[0]!.snippet.includes("альфа"));
    assert.equal(alpha[0]!.snippet, "Расскажи про альфа-частицы", "context is clipped around the match");
    // case-insensitive
    assert.deepEqual(searchMessages("АЛЬФА").map((h) => h.messageId), ["u1", "o1"]);
    assert.deepEqual(searchMessages("бета").map((h) => h.messageId), ["b1"]);

    // switching the branch makes the other answer searchable
    setHead(s.id, "a1");
    assert.deepEqual(searchMessages("альфа").map((h) => h.messageId), ["u1", "a1", "o1"]);
    assert.deepEqual(searchMessages("бета"), []);
    setHead(s.id, "b1");
    assert.deepEqual(searchMessages("альфа").map((h) => h.messageId), ["u1", "o1"]);

    // too short / unknown
    assert.deepEqual(searchMessages("а"), []);
    assert.deepEqual(searchMessages("   "), []);
    assert.deepEqual(searchMessages("нет-такого-слова"), []);
    // the limit is honoured
    const many = chat();
    try {
      for (let i = 0; i < 7; i++) appendMessage(many.id, msg(many.id, `m${i}`, i ? `m${i - 1}` : null, "user", `игла номер ${i}`));
      assert.equal(searchMessages("игла", 4).length, 4);
      assert.equal(searchMessages("игла").length, 7);
    } finally {
      void deleteSession(many.id);
    }
  } finally {
    void deleteSession(s.id);
    void deleteSession(other.id);
  }
});

test("snippet: the match is shown with a window of context", () => {
  const s = chat();
  try {
    const head = "x".repeat(80);
    const tail = "y".repeat(120);
    appendMessage(s.id, msg(s.id, "u1", null, "user", `${head} игла ${tail}`));
    const hit = searchMessages("игла")[0]!;
    assert.ok(hit.snippet.startsWith("…"), "clipped before the match");
    assert.ok(hit.snippet.includes("игла"));
    assert.ok(!hit.snippet.endsWith("…"), "the window ends 90 characters after the match");
    // "…" + 60 characters before the match + the match itself + 90 characters after it
    assert.equal(hit.snippet.length, 1 + 60 + "игла".length + 90);
  } finally {
    void deleteSession(s.id);
  }
});

test("setFocus zeroes unread and stops the counter; an unfocused session counts incoming answers", () => {
  const a = chat();
  const b = chat();
  try {
    setFocus(null);
    touchSession(a.id, { incoming: true });
    touchSession(a.id, { incoming: true });
    touchSession(a.id, { incoming: true, preview: "третье сообщение" });
    assert.equal(getSession(a.id).unread, 3);
    assert.equal(getSession(a.id).preview, "третье сообщение");

    // focusing zeroes the counter …
    setFocus(a.id);
    assert.equal(getSession(a.id).unread, 0);
    // … and while it stays focused nothing is counted
    touchSession(a.id, { incoming: true });
    touchSession(a.id, { incoming: true, preview: "ещё" });
    assert.equal(getSession(a.id).unread, 0);
    assert.equal(getSession(a.id).preview, "ещё", "the preview is still refreshed");
    // focusing again with nothing unread is harmless
    setFocus(a.id);
    assert.equal(getSession(a.id).unread, 0);

    // another session is not focused
    touchSession(b.id, { incoming: true });
    assert.equal(getSession(b.id).unread, 1);
    assert.equal(getSession(a.id).unread, 0, "still the focused one");

    // leaving …
    setFocus(null);
    touchSession(a.id, { incoming: true });
    assert.equal(getSession(a.id).unread, 1);

    // an outgoing message does not count
    touchSession(b.id, {});
    touchSession(b.id, { incoming: false });
    assert.equal(getSession(b.id).unread, 1);

    // unknown session: no-op
    touchSession("s_nope", { incoming: true });
    setFocus("s_nope");
  } finally {
    setFocus(null);
    void deleteSession(a.id);
    void deleteSession(b.id);
  }
});

test("touchSession: updates the time (never backwards) and clips the preview", () => {
  const s = chat();
  try {
    const t0 = getSession(s.id).updatedAt;
    touchSession(s.id, { at: t0 + 5000, preview: "п".repeat(200) });
    assert.equal(getSession(s.id).updatedAt, t0 + 5000);
    assert.equal(getSession(s.id).preview!.length, 90);
    touchSession(s.id, { at: t0 + 1000 });
    assert.equal(getSession(s.id).updatedAt, t0 + 5000, "an older timestamp does not move the session down");
    touchSession(s.id, { preview: "" });
    assert.equal(getSession(s.id).preview, undefined, "an empty preview is removed");
  } finally {
    void deleteSession(s.id);
  }
});

/* ── recovery ── */

test("recovery in-process: loadSessions re-reads every log and reproduces the threads", async () => {
  const s = chat();
  try {
    const u1 = msg(s.id, "u1", null, "user", "вопрос");
    const a1 = msg(s.id, "a1", "u1", "assistant", "ответ");
    const b1 = msg(s.id, "b1", "u1", "assistant", "другой ответ", { edited: true });
    for (const m of [u1, a1, b1]) appendMessage(s.id, m);
    setHead(s.id, "a1");
    await waitForLog(s.id, hasLineCount(8), "the full log");

    const before = threadOf(s.id);
    const expected = structuredClone(before);
    const siblings = childrenOf(s.id, "u1").map((m) => m.id);
    const sessionBefore = asPersisted(getSession(s.id));
    await loadSessions();
    assert.deepEqual(threadOf(s.id), expected);
    assert.deepEqual(getSession(s.id), sessionBefore);
    assert.deepEqual(childrenOf(s.id, "u1").map((m) => m.id), siblings);
    assert.equal(getMessage(s.id, "b1")!.edited, true);
    // loaded from disk: fresh objects
    assert.ok(threadOf(s.id)[0] !== before[0]);
  } finally {
    void deleteSession(s.id);
  }
});

test("recovery: a truncated line at the end of a log (crash mid-write) is skipped, the rest loads", async () => {
  const id = "s_truncated";
  const u1 = msg(id, "u1", null, "user", "целое сообщение");
  const a1 = msg(id, "a1", "u1", "assistant", "объёмный ответ ".repeat(40));
  const meta: LogOp = { op: "meta", s: { id, kind: "chat", agentId: "agent_assistant", createdAt: 1, updatedAt: 2, pinned: false, unread: 0, head: "a1" } };
  const whole = [JSON.stringify(meta), JSON.stringify({ op: "add", m: u1 } satisfies LogOp), JSON.stringify({ op: "add", m: a1 } satisfies LogOp)].join("\n");
  await writeFile(paths.session(id), `${whole}\n{"op":"patch","id":"a1","p":{"parts":[{"type":"te`);
  try {
    await loadSessions();
    assert.deepEqual(ids(id), ["u1", "a1"], "the damaged tail is ignored");
    assert.equal(getSession(id).head, "a1");
  } finally {
    await deleteSession(id);
  }
});

test("recovery: a run interrupted by a kill is stopped and its pending approval expired on the next start", async () => {
  // The stores are module-level singletons, so "the next start" needs fresh module instances:
  // one child writes (and dies), a second child boots the stores and reports what it loaded.
  const sessionsUrl = tsUrl("src/daemon/store/sessions.ts");
  const pathsUrl = tsUrl("src/daemon/paths.ts");

  const writer = `
import { existsSync, readFileSync } from "node:fs";
import { ensureDataDir, paths } from ${JSON.stringify(pathsUrl)};
import { appendMessage, createSession } from ${JSON.stringify(sessionsUrl)};
ensureDataDir();
const s = createSession({ kind: "chat", agentId: "agent_assistant" });
const now = Date.now();
appendMessage(s.id, {
  id: "m_a1", sessionId: s.id, parentId: null, role: "assistant", createdAt: now,
  parts: [
    { type: "text", id: "p1", text: "Частичный ответ" },
    { type: "approval", id: "a1", tool: "Bash", title: "t", args: {}, state: "pending" },
  ],
  status: "streaming",
  run: { id: "run_1", sessionId: s.id, messageId: "m_a1", providerId: "mock", model: "mock-1", status: "running", startedAt: now, inputTokens: 0, outputTokens: 0, costUsd: 0, steps: [{ id: "st_1", kind: "approval", title: "t", at: now, status: "running" }] },
});
appendMessage(s.id, { id: "m_u2", sessionId: s.id, parentId: "m_a1", role: "user", createdAt: now + 1, parts: [{ type: "text", text: "следующий вопрос" }], status: "done" });
// meta + add + meta + add + meta: do not exit before the log is on disk
const file = paths.session(s.id);
for (let i = 0; i < 1000 && !(existsSync(file) && readFileSync(file, "utf8").split("\\n").filter(Boolean).length >= 5); i++) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
console.log(JSON.stringify({ id: s.id }));
`;

  const wrote = await runNode(writer, { GLASSHOUSE_HOME: dir! });
  assert.equal(wrote.code, 0, wrote.stderr);
  assert.equal(wrote.stderr.trim(), "", "no warnings while writing");
  const { id } = JSON.parse(wrote.stdout.trim()) as { id: string };

  // what the killed daemon left behind
  assert.equal(findSession(id), undefined, "the test process has not loaded it");
  const before = await readLog(id);
  assert.equal(before.lines.length, 5);
  assert.ok(before.lines.some((l) => l.includes('"status":"streaming"')));
  assert.ok(before.lines.some((l) => l.includes('"state":"pending"')));

  const reader = `
import { readFileSync } from "node:fs";
import { paths } from ${JSON.stringify(pathsUrl)};
import { loadSessions, threadOf } from ${JSON.stringify(sessionsUrl)};
await loadSessions();
console.log(JSON.stringify({ thread: threadOf(${JSON.stringify(id)}), file: readFileSync(paths.session(${JSON.stringify(id)}), "utf8") }));
`;
  const loaded = await runNode(reader, { GLASSHOUSE_HOME: dir! });
  assert.equal(loaded.code, 0, loaded.stderr);
  const { thread, file } = JSON.parse(loaded.stdout.trim()) as { thread: Message[]; file: string };
  assert.equal(thread.length, 2);

  const first = thread[0]!;
  assert.equal(first.id, "m_a1");
  assert.equal(first.status, "stopped", "the interrupted answer is closed");
  assert.equal(first.run?.status, "stopped");
  assert.equal(first.run?.steps[0]?.status, "running", "steps are left as they were recorded");
  assert.equal((first.parts[0] as { text: string }).text, "Частичный ответ", "the partial text is kept");
  const approval = first.parts.find((p): p is Extract<Part, { type: "approval" }> => p.type === "approval")!;
  assert.equal(approval.id, "a1");
  assert.equal(approval.state, "expired", "nobody can answer it anymore");
  assert.equal(approval.decidedBy, "system");
  assert.equal(approval.scope, undefined);

  const second = thread[1]!;
  assert.equal(second.id, "m_u2");
  assert.equal(second.status, "done", "a finished message is not touched");

  // the recovery is persisted too: the log now holds the settled state and nothing pending
  assert.ok(file.includes('"state":"expired"'));
  assert.ok(file.includes('"status":"stopped"'));
  assert.ok(!file.includes('"pending"'));
  assert.ok(!file.includes('"streaming"'));
  const ops = file.split("\n").filter(Boolean).map((l) => (JSON.parse(l) as LogOp).op);
  assert.deepEqual(ops, ["meta", "add", "add"], "rewritten as meta + messages");

  await deleteSession(id);
});

test("a torn final line does not consume the first message written after a restart", async () => {
  const id = "s_torn_tail";
  const sessionsUrl = tsUrl("src/daemon/store/sessions.ts");
  const first = msg(id, "m_before", null, "user");
  const next = msg(id, "m_after", first.id, "assistant");
  const initial: Session = {
    id, kind: "chat", agentId: "agent_assistant", createdAt: 1, updatedAt: 1, pinned: false, unread: 0, head: first.id,
  };
  const log = [JSON.stringify({ op: "meta", s: initial }), JSON.stringify({ op: "add", m: first }), '{"op":'].join("\n");
  await writeFile(paths.session(id), log);
  const continued = await runNode(`
    import { loadSessions, appendMessage, flushSessions } from ${JSON.stringify(sessionsUrl)};
    await loadSessions();
    appendMessage(${JSON.stringify(id)}, ${JSON.stringify(next)});
    await flushSessions();
  `, { GLASSHOUSE_HOME: dir! });
  assert.equal(continued.code, 0, continued.stderr);
  const restarted = await runNode(`
    import { loadSessions, threadOf } from ${JSON.stringify(sessionsUrl)};
    await loadSessions();
    console.log(JSON.stringify(threadOf(${JSON.stringify(id)}).map((message) => message.id)));
  `, { GLASSHOUSE_HOME: dir! });
  assert.equal(restarted.code, 0, restarted.stderr);
  assert.deepEqual(JSON.parse(restarted.stdout), [first.id, next.id]);
});

/* ── compaction ── */

test("compaction: past 3000 operations the log is rewritten as meta + messages and still replays identically", async () => {
  const s = chat();
  try {
    const before = Date.now();
    // 1500 messages × (add + meta) + the opening meta = 3001 operations: one past the threshold
    for (let i = 0; i < 1500; i++) appendMessage(s.id, msg(s.id, `m${i}`, i ? `m${i - 1}` : null, i % 2 ? "assistant" : "user", "x"));
    assert.equal(ids(s.id).length, 1500);

    const isCompacted = (log: Log): boolean => log.lines.length === 1501 && log.ops[0]!.op === "meta" && log.ops.every((o) => o.op !== "meta" || o === log.ops[0]);
    const compacted = await waitForLog(s.id, isCompacted, "the log to be rewritten (1501 lines)");
    assert.equal(compacted.ops.filter((o) => o.op === "add").length, 1500, "one line per message, the per-append meta records are gone");
    const replayed = replayedThread(replay(compacted.ops));
    assert.deepEqual(replayed.map((m) => m.id), ids(s.id));

    // appends continue on the compacted file: 200 more messages = 400 more operations, no second rewrite
    for (let i = 1500; i < 1700; i++) appendMessage(s.id, msg(s.id, `m${i}`, `m${i - 1}`, i % 2 ? "assistant" : "user", "x"));
    const final = await waitForLog(s.id, hasLineCount(1901), "the remaining appends (1901 lines)");
    assert.equal(final.lines.length, 1901);
    // 3401 operations were written in total; the file is far shorter than that
    assert.ok(final.lines.length < 3401, `${final.lines.length} lines on disk for 3401 persisted operations`);

    const state = replay(final.ops);
    assert.deepEqual(replayedThread(state).map((m) => m.id), ids(s.id));
    assert.equal(state.messages.size, 1700);
    assert.equal(state.session?.head, "m1699");
    assert.deepEqual(state.session, asPersisted(getSession(s.id)));
    // and the content, not only the ids
    assert.deepEqual(replayedThread(state).map((m) => [m.id, m.role, m.parentId]), threadOf(s.id).map((m) => [m.id, m.role, m.parentId]));
    assert.ok(Date.now() - before < 8000);
  } finally {
    void deleteSession(s.id);
  }
});

test("compaction: a reload from the compacted log reproduces the same thread", async () => {
  const id = "s_compacted";
  const meta: LogOp = { op: "meta", s: { id, kind: "chat", agentId: "agent_assistant", createdAt: 1, updatedAt: 2, pinned: false, unread: 0, head: null } };
  const lines = [JSON.stringify(meta)];
  let head: string | null = null;
  for (let i = 0; i < 3100; i++) {
    // what appendMessage writes: the message, then the session with the moved head
    const m = msg(id, `c${i}`, head, "user", `строка ${i}`);
    head = m.id;
    lines.push(JSON.stringify({ op: "add", m } satisfies LogOp));
    lines.push(JSON.stringify({ op: "meta", s: { ...meta.s, head } } satisfies LogOp));
  }
  await writeFile(paths.session(id), `${lines.join("\n")}\n`);
  try {
    const t0 = Date.now();
    await loadSessions();
    // more than 3000 operations on disk: the reload compacts immediately
    const log = await waitForLog(id, (l) => l.lines.length === 1 + 3100, "compaction on load");
    assert.equal(log.lines.length, 3101, "meta + every message");
    assert.equal(log.ops[0]!.op, "meta");
    assert.equal(getSession(id).head, "c3099");
    assert.ok(Date.now() - t0 < 8000);
  } finally {
    await deleteSession(id);
  }
});
