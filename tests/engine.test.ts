// src/daemon/engine/engine.ts: the run loop, queue, stop, branching edits, approvals and routing.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { currentSeq, eventsAfter, onEvent, type SeqEvent } from "../src/daemon/bus.ts";
import { activeRunFor, decideApproval, editAndResend, isBusy, queueFor, regenerate, stopRun, submit } from "../src/daemon/engine/engine.ts";
import { MockProvider } from "../src/daemon/providers/mock.ts";
import type { ApprovalDecision, Provider, ProviderDef, ProviderEvent, ProviderResult, RunRequest } from "../src/daemon/providers/types.ts";
import { createAgent, deleteAgent } from "../src/daemon/store/agents.ts";
import { childrenOf, createSession, getMessage, getSession, threadOf, updateSession } from "../src/daemon/store/sessions.ts";
import { snapshot } from "../src/daemon/store/usage.ts";
import { updateSettings } from "../src/daemon/store/config.ts";
import type { Message, Part, PhaseCode, ProviderInfo, RunEvent } from "../src/shared/types.ts";
import { bootDaemon, registerOfflineProviders, removeDir, sleep, useProviders, waitFor } from "./helpers.ts";

let dir: string | undefined;

before(async () => {
  dir = await bootDaemon();
  await registerOfflineProviders();
});

after(async () => {
  await removeDir(dir);
});

/* ── fixtures ── */

type ApprovalPart = Extract<Part, { type: "approval" }>;
interface ScriptContext {
  signal: AbortSignal;
  /** the decisions the engine sent back through `respond` */
  decisions: ApprovalDecision[];
}
type Script = (ctx: ScriptContext) => AsyncGenerator<ProviderEvent, ProviderResult, void>;

/** A provider defined inside a test; its behaviour is the generator the test hands in. */
class InlineProvider implements Provider {
  readonly def: ProviderDef;
  readonly calls: RunRequest[] = [];
  readonly decisions: ApprovalDecision[] = [];
  private readonly script: Script;

  constructor(id: string, script: Script, options: { agentic?: boolean; kind?: ProviderInfo["kind"] } = {}) {
    this.script = script;
    this.def = { id, kind: options.kind ?? "mock", name: `Inline ${id}`, vendor: "test", agentic: options.agentic ?? true, supportsTools: true, supportsReasoning: true, supportsWeb: false };
  }

  async detect(): Promise<ProviderInfo> {
    return {
      id: this.def.id,
      kind: this.def.kind,
      name: this.def.name,
      vendor: this.def.vendor,
      status: "ok",
      models: [{ id: "inline-1" }],
      defaultModel: "inline-1",
      supportsTools: true,
      supportsReasoning: true,
      supportsWeb: false,
      agentic: this.def.agentic,
    };
  }

  async listModels(): Promise<{ id: string }[]> {
    return [{ id: "inline-1" }];
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: "inline" };
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    this.calls.push(req);
    return yield* this.script({ signal: req.signal, decisions: this.decisions });
  }
}

/** Registers `provider` as the only engine and makes it the default. */
async function onlyProvider(provider: Provider): Promise<void> {
  await useProviders([provider]);
  updateSettings({ defaultProviderId: provider.def.id });
}

const chat = (agentId = "agent_assistant"): string => createSession({ kind: "chat", agentId }).id;

const ids = (sessionId: string): string[] => threadOf(sessionId).map((m) => m.id);

/** Waits until the last message of the visible thread is a settled assistant answer. */
async function settled(sessionId: string): Promise<Message> {
  const out: { last?: Message } = {};
  await waitFor(() => {
    const th = threadOf(sessionId);
    out.last = th[th.length - 1];
    return !!out.last && out.last.role === "assistant" && out.last.status !== "streaming";
  }, 8000, "the assistant answer to settle");
  return out.last!;
}

/** Submits one message and waits for its answer. */
async function ask(sessionId: string, text: string): Promise<{ user: Message; answer: Message }> {
  const user = submit({ sessionId, text });
  const answer = await settled(sessionId);
  assert.equal(answer.parentId, user.id, "the answer continues the question");
  return { user, answer };
}

function approvalOf(sessionId: string): ApprovalPart | undefined {
  for (const m of threadOf(sessionId)) for (const p of m.parts) if (p.type === "approval") return p;
  return undefined;
}

function updatedMessage(e: SeqEvent): Message {
  if (e.type !== "message.updated") throw new Error(`expected message.updated, got ${e.type}`);
  return e.message;
}

const isEngineError = (err: unknown): boolean => err instanceof Error && (err as { code?: unknown }).code === "engine";

/* ── (a) golden trace ── */

const EPHEMERAL_TYPES: RunEvent["type"][] = ["message.delta", "phase", "typing"];

test("(a) golden trace: what one submit announces, in order", async () => {
  const s = chat();
  const live: SeqEvent[] = [];
  const off = onEvent((e) => live.push(e));
  const mark = currentSeq();
  submit({ sessionId: s, text: "Покажи пример" });
  const answer = await settled(s);
  off();

  const persisted = eventsAfter(mark);
  const types = persisted.map((e) => e.type);

  // sequence numbers: consecutive on the live bus, strictly increasing in the replay
  for (let i = 1; i < live.length; i++) assert.equal(live[i]!.seq, live[i - 1]!.seq + 1, "live seq");
  for (let i = 1; i < persisted.length; i++) assert.ok(persisted[i]!.seq > persisted[i - 1]!.seq, "replay seq");
  // every persisted event was delivered live with the same payload, in the same order …
  const liveBySeq = new Map(live.map((e) => [e.seq, e]));
  persisted.forEach((e, i) => {
    assert.ok(liveBySeq.has(e.seq), `event #${i} (${e.type}) was replayed but never delivered live`);
    assert.deepEqual(liveBySeq.get(e.seq), e, `replay of ${e.type} #${i} differs from what was delivered live`);
    if (i > 0) {
      const prev = persisted[i - 1]!;
      assert.ok(live.findIndex((x) => x.seq === e.seq) > live.findIndex((x) => x.seq === prev.seq), `replay order of ${e.type} #${i} differs from live`);
    }
  });
  // … and everything the replay leaves out is high-frequency traffic delivered live only
  const persistedSeqs = new Set(persisted.map((e) => e.seq));
  const liveOnly = live.filter((e) => !persistedSeqs.has(e.seq));
  assert.ok(liveOnly.every((e) => EPHEMERAL_TYPES.includes(e.type) || e.type === "message.updated"), `only deltas / phases / typing / mid-run snapshots may be live-only, got ${liveOnly.map((e) => e.type).join(", ")}`);
  const liveTypes = new Set(live.map((e) => e.type));
  assert.ok(liveTypes.has("message.delta") && liveTypes.has("phase") && liveTypes.has("typing"));
  for (const t of EPHEMERAL_TYPES) assert.equal(types.includes(t), false, `${t} must not be replayed`);

  // start: the session row, the user's message, the queue counters, the empty assistant message, then the run
  const startedAt = types.indexOf("run.started");
  assert.ok(startedAt > 0);
  assert.deepEqual(types.slice(0, startedAt + 1), ["session.updated", "message.updated", "queue", "queue", "message.updated", "run.started"]);
  const [row, userAnnounce, , , assistantAnnounce, started] = persisted;
  assert.ok(row && row.type === "session.updated" && row.session.id === s);
  assert.equal(updatedMessage(userAnnounce!).status, "done");
  assert.equal(updatedMessage(userAnnounce!).role, "user");
  const userPart = updatedMessage(userAnnounce!).parts[0];
  assert.ok(userPart?.type === "text" && userPart.text === "Покажи пример");
  assert.equal(updatedMessage(assistantAnnounce!).id, answer.id);
  assert.equal(updatedMessage(assistantAnnounce!).status, "streaming");
  assert.deepEqual(updatedMessage(assistantAnnounce!).parts, []);
  assert.ok(started && started.type === "run.started" && started.run.status === "running" && started.run.steps.length === 0 && started.run.messageId === answer.id);

  // end: the finished answer, then the run status, then the session row
  assert.deepEqual(types.slice(-4), ["message.updated", "run.status", "session.updated", "usage"]);
  const [finalMsg, finalStatus, finalRow, usage] = persisted.slice(-4);
  assert.equal(updatedMessage(finalMsg!).status, "done");
  assert.deepEqual(updatedMessage(finalMsg!), answer, "the store holds what was announced");
  assert.ok(finalStatus && finalStatus.type === "run.status" && finalStatus.status === "done");
  assert.ok(finalRow && finalRow.type === "session.updated" && finalRow.session.id === s && typeof finalRow.session.preview === "string" && finalRow.session.preview.length > 0);
  assert.ok(usage && usage.type === "usage" && usage.usage.runs >= 1 && usage.usage.inputTokens > 0);
  // after the final run status only the session row and the usage counter follow
  assert.ok(types.slice(types.lastIndexOf("run.status") + 1).every((t) => t === "session.updated" || t === "usage"));

  // phases arrive as codes: thinking → the mock's context / reasoning → the tool → writing the answer
  const phases = live.filter((e) => e.type === "phase").map((e) => (e.type === "phase" ? e.code : ("x" as PhaseCode)));
  assert.equal(phases[0], "thinking");
  assert.ok(phases.includes("writing"), phases.join(" | "));
  assert.ok(phases.includes("reading"), phases.join(" | "));
  // the last phase is "writing": the text follows the tool call
  assert.equal(phases[phases.length - 1], "writing");

  // typing indicator: on while the answer streams, off once it settled
  const typing = live.filter((e) => e.type === "typing").map((e) => (e.type === "typing" ? e.on : undefined));
  assert.deepEqual(typing, [true, false]);
});

/* ── (b) the stored answer ── */

test("(b) the answer ends done with reasoning → tool → text, and a run with steps and tokens", async () => {
  const s = chat();
  const ledgerBefore = snapshot();
  const { user, answer } = await ask(s, "Покажи список файлов");
  try {
    assert.equal(answer.status, "done");
    assert.equal(answer.error, undefined);
    assert.equal(answer.role, "assistant");
    assert.equal(answer.agentId, "agent_assistant");
    assert.equal(answer.edited, undefined);
    assert.deepEqual(user.parts, [{ type: "text", text: "Покажи список файлов" }]);
    assert.equal(user.status, "done");

    assert.deepEqual(answer.parts.map((p) => p.type), ["reasoning", "tool", "text"]);
    const [reasoning, tool, text] = answer.parts as [Extract<Part, { type: "reasoning" }>, Extract<Part, { type: "tool" }>, Extract<Part, { type: "text" }>];
    assert.ok(reasoning.text.length > 0);
    assert.equal(tool.name, "list_dir");
    assert.deepEqual(tool.args, { path: "." });
    assert.equal(tool.status, "done");
    assert.ok(tool.result!.includes("README.md"));
    assert.ok(tool.summary!.includes("."));
    assert.ok(text.text.includes("Вы написали: «Покажи список файлов»"));
    assert.ok(text.id && reasoning.id, "streamed parts carry ids so deltas can find them");

    const run = answer.run!;
    assert.equal(run.status, "done");
    assert.equal(run.messageId, answer.id);
    assert.equal(run.sessionId, s);
    assert.equal(run.agentId, "agent_assistant");
    assert.equal(run.providerId, "mock");
    assert.equal(run.model, "mock-1");
    assert.ok(run.steps.length >= 2, "at least the request and the tool");
    assert.deepEqual(run.steps.map((st) => st.kind), ["request", "tool"]);
    assert.ok(run.steps.every((st) => st.status !== "running"), "no step is left running");
    assert.equal(run.steps[1]!.status, "done");
    assert.equal(typeof run.steps[1]!.durationMs, "number");
    assert.match(run.steps[0]!.title, /Тестовая модель/);
    assert.ok(run.inputTokens > 0 && run.outputTokens > 0);
    assert.equal(run.costUsd, 0, "the mock model is free");
    assert.ok(run.endedAt! >= run.startedAt);
    for (const st of run.steps) assert.ok(st.at >= run.startedAt && st.at <= run.endedAt!);

    // what the store holds is the settled answer
    assert.deepEqual(getMessage(s, answer.id), answer);
    assert.deepEqual(ids(s), [user.id, answer.id]);
    assert.equal(getSession(s).head, answer.id);
    assert.ok(getSession(s).preview!.length > 0 && getSession(s).preview!.length <= 90);
    assert.equal(getSession(s).unread, 1, "an answer that arrived in the background is counted");
    assert.equal(activeRunFor(s), undefined);

    // the usage ledger recorded the run
    const ledgerAfter = snapshot();
    assert.equal(ledgerAfter.runs, ledgerBefore.runs + 1);
    assert.equal(ledgerAfter.inputTokens, ledgerBefore.inputTokens + run.inputTokens);
    assert.equal(ledgerAfter.outputTokens, ledgerBefore.outputTokens + run.outputTokens);
  } finally {
    assert.ok(true);
  }
});

/* ── (c) queue ── */

test("(c) queue: three messages back-to-back wait their turn and keep the thread u a u a u a", async () => {
  const mock = await registerOfflineProviders();
  const callsBefore = mock.calls.length;
  const s = chat();
  const queueEvents: number[] = [];
  const off = onEvent((e) => { if (e.type === "queue" && e.sessionId === s) queueEvents.push(e.count); });
  const first = submit({ sessionId: s, text: "первый вопрос" });
  assert.equal(queueFor(s), 0, "the first message starts its run at once");
  assert.ok(isBusy(s) && activeRunFor(s));
  const second = submit({ sessionId: s, text: "второй вопрос" });
  assert.equal(queueFor(s), 1);
  const third = submit({ sessionId: s, text: "третий вопрос" });
  assert.equal(queueFor(s), 2);
  // only one run is active; the other two are waiting
  assert.equal(activeRunFor(s)?.messageId, threadOf(s)[1]!.id);
  assert.deepEqual(threadOf(s).map((m) => m.role), ["user", "assistant", "user", "user"]);
  assert.equal(mock.calls.length, callsBefore + 1, "one request at a time");
  assert.deepEqual(threadOf(s).map((m) => m.status), ["done", "streaming", "queued", "queued"]);

  // A new message while the second answer streams must follow the third question.
  await waitFor(() => queueFor(s) === 1 && isBusy(s), 7000, "the second answer to start");
  const fourth = submit({ sessionId: s, text: "четвёртый вопрос", expectedParent: third.id });

  await waitFor(() => queueFor(s) === 0 && !isBusy(s), 20_000, "the queue to drain");
  off();

  const th = threadOf(s);
  assert.deepEqual(th.map((m) => m.role), ["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant"]);
  assert.deepEqual(th.map((m) => m.id), [first.id, th[1]!.id, second.id, th[3]!.id, third.id, th[5]!.id, fourth.id, th[7]!.id]);
  assert.ok(th.every((m) => m.status === "done"), th.map((m) => m.status).join(","));
  for (let i = 1; i < th.length; i++) assert.equal(th[i]!.parentId, th[i - 1]!.id, "one unbroken chain");
  assert.equal(queueFor(s), 0);
  assert.equal(activeRunFor(s), undefined);
  assert.deepEqual(queueEvents, [1, 0, 1, 2, 1, 2, 1, 0]);
  // each run was asked about its own question, with the earlier turns as context
  assert.equal(mock.calls.length, callsBefore + 4);
  const prompts = mock.calls.slice(callsBefore).map((r) => r.prompt);
  assert.ok(prompts[0]!.endsWith("первый вопрос"));
  assert.ok(prompts[1]!.includes("Пользователь: первый вопрос") && prompts[1]!.includes("Ассистент: ") && prompts[1]!.endsWith("второй вопрос"));
  assert.ok(prompts[2]!.endsWith("третий вопрос"));
  // … and each answer came from the same agent
  for (const r of mock.calls.slice(callsBefore)) assert.equal(r.agent.id, "agent_assistant");
});

/* ── (d) stop ── */

test("(d) stop: the active answer is stopped and what was queued is dropped", async () => {
  const slow = new MockProvider();
  slow.chunk = 1;
  slow.delayMs = 3;
  await onlyProvider(slow);
  try {
    const s = chat();
    const first = submit({ sessionId: s, text: "долгий ответ" });
    const queued = submit({ sessionId: s, text: "сообщение в очереди" });
    assert.equal(queueFor(s), 1);
    const streaming = threadOf(s)[1]!;
    assert.equal(streaming.status, "streaming");
    await sleep(300);
    assert.equal(getMessage(s, streaming.id)!.status, "streaming", "still streaming before the stop");

    const stopAt = currentSeq();
    assert.equal(stopRun(s), true);
    assert.equal(queueFor(s), 0, "the queue is dropped at once");
    await waitFor(() => getMessage(s, streaming.id)?.status === "stopped", 8000, "the answer to stop");

    const stopped = getMessage(s, streaming.id)!;
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.run?.status, "stopped");
    assert.equal(stopped.error, undefined, "a stop is not an error");
    assert.ok(stopped.run!.endedAt! >= stopped.run!.startedAt);
    assert.ok(stopped.parts.some((p) => p.type === "reasoning" || p.type === "text"), "whatever had arrived is kept");
    assert.equal(activeRunFor(s), undefined);
    assert.equal(isBusy(s), false);
    // Both the waiting message and its active predecessor publish their stopped states.
    assert.deepEqual(eventsAfter(stopAt).map((e) => e.type), ["message.updated", "queue", "message.updated", "run.status", "session.updated", "usage"]);
    assert.equal(getMessage(s, queued.id)?.status, "stopped");

    // the queued message never gets an answer
    const atStop = ids(s);
    assert.deepEqual(atStop, [first.id, streaming.id, queued.id]);
    await sleep(1500);
    assert.deepEqual(ids(s), atStop, "nothing is added to the thread after the stop");
    assert.equal(threadOf(s).filter((m) => m.role === "assistant").length, 1);
    assert.deepEqual(childrenOf(s, queued.id), []);
    assert.equal(queueFor(s), 0);
    assert.equal(slow.calls.length, 1, "the model was never asked about the queued message");

    // stopping an idle session reports that there was nothing to stop …
    assert.equal(stopRun(s), false);
    // … and the chat still works afterwards
    const { user, answer } = await ask(s, "после остановки");
    assert.equal(answer.status, "done");
    assert.equal(user.parentId, queued.id, "the next answer follows the whole visible thread");
    assert.equal(getSession(s).head, answer.id);
  } finally {
    await registerOfflineProviders();
  }
});

test("stop: a run waiting on a provider that only reacts to the abort signal still stops", async () => {
  let releases = 0;
  const blocked = new InlineProvider("blocked", async function* ({ signal }) {
    yield { type: "text", text: "начало" };
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      releases++;
    });
    return { finish: "aborted" };
  });
  await onlyProvider(blocked);
  try {
    const s = chat();
    submit({ sessionId: s, text: "зависни" });
    await waitFor(() => releases === 1, 8000, "the provider to block");
    assert.equal(stopRun(s), true);
    const answer = await settled(s);
    assert.equal(answer.status, "stopped");
    assert.equal(answer.run?.status, "stopped");
  } finally {
    await registerOfflineProviders();
  }
});

/* ── (e) regenerate ── */

test("(e) regenerate: the new answer is a sibling; the old one stays reachable", async () => {
  const s = chat();
  const { user, answer: old } = await ask(s, "первый вариант");
  const regenerateAt = currentSeq();
  regenerate(s, old.id);
  // at once: the old answer is off the visible thread, a new one is streaming
  const visible = threadOf(s);
  assert.deepEqual(visible.map((m) => [m.id, m.status]), [[user.id, "done"], [visible[1]!.id, "streaming"]]);
  assert.notEqual(visible[1]!.id, old.id);
  assert.equal(visible[1]!.parentId, user.id);
  assert.equal(getMessage(s, old.id)!.status, "done", "the old answer is still stored");
  assert.equal(getSession(s).head, visible[1]!.id);
  assert.ok(isBusy(s));
  // a run was announced for the new answer: first the head switch (session row), then the queues, the
  // fresh assistant message and the run
  assert.deepEqual(eventsAfter(regenerateAt).map((e) => e.type).slice(0, 5), ["session.updated", "queue", "queue", "message.updated", "run.started"]);

  const fresh = await settled(s);
  assert.equal(fresh.id, visible[1]!.id);
  assert.equal(fresh.status, "done");
  assert.deepEqual(ids(s), [user.id, fresh.id]);
  assert.deepEqual(childrenOf(s, user.id).map((m) => m.id), [old.id, fresh.id], "the old answer is a sibling of the new one");
  assert.deepEqual(childrenOf(s, old.id), []);
  assert.equal(getMessage(s, old.id), old);
  // switching back shows the old answer again
  const { setHead } = await import("../src/daemon/store/sessions.ts");
  setHead(s, old.id);
  assert.deepEqual(ids(s), [user.id, old.id]);
});

test("regenerate: only settled assistant answers, and only while the chat is idle", async () => {
  const s = chat();
  const { user, answer } = await ask(s, "вопрос");
  assert.throws(() => regenerate(s, user.id), isEngineError, "a user message cannot be regenerated");
  assert.throws(() => regenerate(s, "m_ghost"), isEngineError);
  assert.throws(() => regenerate("s_nope", answer.id), isEngineError);
  const busy = new InlineProvider("busy", async function* ({ signal }) {
    yield { type: "text", text: "…" };
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    return { finish: "aborted" };
  });
  await onlyProvider(busy);
  try {
    const other = chat();
    submit({ sessionId: other, text: "занято" });
    await waitFor(() => getMessage(other, threadOf(other)[1]!.id)!.parts.length > 0, 8000, "the run to start");
    assert.throws(() => regenerate(other, threadOf(other)[1]!.id), isEngineError, "not while a run is active");
    assert.throws(() => editAndResend(other, threadOf(other)[0]!.id, "правка"), isEngineError);
    stopRun(other);
    await settled(other);
  } finally {
    await registerOfflineProviders();
  }
});

/* ── (f) edit ── */

test("(f) editAndResend: the edited message replaces its original and is marked edited", async () => {
  const s = chat();
  const { user, answer: old } = await ask(s, "старый текст");
  const edited = editAndResend(s, user.id, "  новый текст  ");
  assert.equal(edited.edited, true);
  assert.equal(edited.role, "user");
  assert.equal(edited.status, "done");
  assert.equal(edited.parentId, null, "it takes the place of the original");
  assert.deepEqual(edited.parts, [{ type: "text", text: "новый текст" }]);
  assert.equal(getMessage(s, edited.id), edited);
  // at once: the original question and its answer are off the visible thread
  assert.deepEqual(threadOf(s).map((m) => [m.id, m.status]), [[edited.id, "done"], [threadOf(s)[1]!.id, "streaming"]]);
  assert.equal(getMessage(s, user.id)!.edited, undefined, "the original is untouched");

  const fresh = await settled(s);
  assert.equal(fresh.status, "done");
  assert.deepEqual(ids(s), [edited.id, fresh.id]);
  assert.equal(getSession(s).head, fresh.id);
  assert.deepEqual(childrenOf(s, null).map((m) => m.id), [user.id, edited.id], "the old question is a sibling");
  assert.equal(getMessage(s, old.id), old);
});

test("editAndResend: only the user's own messages, with text", async () => {
  const s = chat();
  const { user, answer } = await ask(s, "текст");
  assert.throws(() => editAndResend(s, answer.id, "правка"), isEngineError, "an answer cannot be edited");
  assert.throws(() => editAndResend(s, "m_ghost", "правка"), isEngineError);
  assert.throws(() => editAndResend("s_nope", user.id, "правка"), isEngineError);
  assert.throws(() => editAndResend(s, user.id, "   "), isEngineError, "an edit needs text");
  assert.throws(() => editAndResend(s, user.id, "x".repeat(60_001)), isEngineError);
  assert.deepEqual(ids(s), [user.id, answer.id], "nothing changed");
});

/* ── (g) expectedParent ── */

test("(g) submit: a stale expectedParent returns a conflict and changes nothing", async () => {
  const s = chat();
  const { user, answer } = await ask(s, "вопрос");
  const mark = currentSeq();
  assert.throws(() => submit({ sessionId: s, text: "не туда", expectedParent: "m_stale" }), { code: "conflict" });
  assert.throws(() => submit({ sessionId: s, text: "не туда", expectedParent: null }), { code: "conflict" }, "the thread is not empty anymore");
  assert.throws(() => submit({ sessionId: s, text: "не туда", expectedParent: user.id }), { code: "conflict" }, "the client missed the last answer");
  assert.deepEqual(ids(s), [user.id, answer.id]);
  assert.equal(queueFor(s), 0);
  assert.deepEqual(eventsAfter(mark), [], "a rejected submit announces nothing");

  // the head the client saw → accepted
  const next = submit({ sessionId: s, text: "туда", expectedParent: answer.id });
  assert.equal(next.status, "done");
  assert.equal((await settled(s)).status, "done");
  assert.equal(getSession(s).head, next.id === undefined ? "" : threadOf(s)[threadOf(s).length - 1]!.id);
});

test("submit: an empty thread accepts expectedParent null, and only then", async () => {
  const s = chat();
  const first = submit({ sessionId: s, text: "в пустой чат", expectedParent: null });
  assert.equal(first.parentId, null);
  await settled(s);
  assert.throws(() => submit({ sessionId: s, text: "ещё", expectedParent: null }), { code: "conflict" });
});

/* ── (h) unsupported tool calls ── */

test("(h) a provider that returns a tool call gets tools-unsupported instead of a finished answer", async () => {
  const toolCaller = new InlineProvider("tool-caller", async function* () {
    yield { type: "text", text: "Смотрю, что есть:" };
    return { finish: "tool-call", toolCalls: [{ id: "call_1", name: "list_dir", args: { path: "." } }] };
  });
  await onlyProvider(toolCaller);
  try {
    const s = chat();
    const { user, answer } = await ask(s, "покажи файлы");
    assert.equal(answer.status, "error");
    assert.equal(answer.error?.code, "tools-unsupported");
    assert.match(answer.error?.message ?? "", /инструмент/i);
    assert.equal(answer.run?.status, "error");
    assert.deepEqual(answer.parts.map((p) => p.type), ["text"], "what streamed before the call is kept");
    assert.equal(answer.parentId, user.id);
    assert.equal(activeRunFor(s), undefined);
    assert.equal(toolCaller.calls.length, 1);
  } finally {
    await registerOfflineProviders();
  }
});

/* ── (i) approvals ── */

/** Yields an approval request, waits for `respond`, then answers according to the decision. */
function approvalProvider(id = "approval"): InlineProvider {
  return new InlineProvider(id, async function* ({ signal, decisions }) {
    let decide!: (d: ApprovalDecision) => void;
    const decision = new Promise<ApprovalDecision>((resolve) => { decide = resolve; });
    yield { type: "text", text: "Сейчас выполню." };
    yield {
      type: "approval-request",
      request: { id: "ap1", tool: "Bash", title: "npm test", description: "Run the test suite", args: { command: "npm test" } },
      respond: decide,
    };
    // a provider must react to the abort signal (the run may be stopped while it waits): a stopped
    // run never calls respond, and the one-shot abort event may already have fired
    const d = await Promise.race([
      decision,
      new Promise<null>((resolve) => {
        if (signal.aborted) resolve(null);
        else signal.addEventListener("abort", () => resolve(null), { once: true });
      }),
    ]);
    if (!d) return { finish: "aborted" };
    decisions.push(d);
    yield { type: "text", text: d.behavior === "allow" ? "Тесты пройдены." : "Пропущено." };
    return { finish: "stop", usage: { input: 10, output: 5 } };
  });
}

/** Submits and waits until the approval card is waiting for the user. */
async function untilPending(s: string): Promise<void> {
  await waitFor(() => approvalOf(s)?.state === "pending", 8000, "the approval request");
}

/** Approval cards as they were announced on the bus after `mark` (message.part events). */
function announcedApprovals(mark: number): ApprovalPart[] {
  return eventsAfter(mark).flatMap((e) => (e.type === "message.part" && e.part.type === "approval" ? [structuredClone(e.part)] : []));
}

test("(i) approval: the run waits with a pending card; allow → allowed by the user, the run completes", async () => {
  const provider = approvalProvider();
  await onlyProvider(provider);
  try {
    const s = chat();
    const mark = currentSeq();
    const phases: PhaseCode[] = [];
    const off = onEvent((e) => { if (e.type === "phase" && e.runId === activeRunFor(s)?.id) phases.push(e.code); });
    submit({ sessionId: s, text: "запусти тесты" });
    await untilPending(s);

    // while waiting
    const waiting = threadOf(s)[1]!;
    assert.equal(waiting.status, "streaming");
    assert.deepEqual(waiting.parts.map((p) => p.type), ["text", "approval"]);
    const pending = approvalOf(s)!;
    assert.match(pending.id, /^ap_/);
    assert.equal(pending.tool, "Bash");
    assert.equal(pending.title, "npm test");
    assert.equal(pending.detail, "Run the test suite");
    assert.deepEqual(pending.args, { command: "npm test" });
    assert.equal(pending.state, "pending");
    assert.equal(pending.decidedBy, undefined);
    assert.equal(pending.scope, undefined);
    assert.equal(activeRunFor(s)?.status, "awaiting");
    assert.ok(activeRunFor(s)!.steps.some((st) => st.kind === "approval" && st.status === "running" && st.title === "npm test"));
    assert.deepEqual(provider.decisions, [], "the provider is still blocked");
    // announced: the card and the run status; the phase says the user is needed
    const announced = eventsAfter(mark).map((e) => e.type);
    assert.ok(announced.includes("message.part") && announced.includes("run.status"));
    assert.ok(phases.includes("awaiting-approval"), phases.join(" | "));
    const runStatuses = eventsAfter(mark).flatMap((e) => (e.type === "run.status" ? [e.status] : []));
    assert.deepEqual(runStatuses, ["awaiting"]);

    // an unknown approval is not decided
    assert.equal(await decideApproval("ap-nope", { behavior: "allow", scope: "once" }), false);
    assert.equal(approvalOf(s)!.state, "pending");

    assert.equal(await decideApproval(pending.id, { behavior: "allow", scope: "once" }), true);
    off();
    const answer = await settled(s);
    assert.equal(answer.id, waiting.id);
    assert.equal(answer.status, "done");
    assert.equal(answer.error, undefined);
    const allowed = announcedApprovals(mark).at(-1)!;
    assert.equal(allowed.state, "allowed");
    assert.equal(allowed.decidedBy, "user");
    assert.equal(allowed.scope, "once");
    assert.deepEqual(answer.parts.map((p) => p.type), ["text", "approval", "text"], "the answer continues after the card");
    assert.equal((answer.parts[2] as { text: string }).text, "Тесты пройдены.");
    // the provider received the allow (the engine annotates its decisions with who decided, `by`)
    assert.deepEqual(provider.decisions.map(({ behavior, scope }) => ({ behavior, scope })), [{ behavior: "allow", scope: "once" }]);
    assert.equal(answer.run?.status, "done");
    assert.ok(answer.run!.steps.some((st) => st.kind === "approval" && st.status === "done"));
    assert.ok(answer.run!.steps.every((st) => st.status !== "running"));
    assert.equal(answer.run!.inputTokens, 10);
    assert.deepEqual(eventsAfter(mark).flatMap((e) => (e.type === "run.status" ? [e.status] : [])), ["awaiting", "running", "done"]);

    // a decision that arrives after the run is over is refused
    assert.equal(await decideApproval(pending.id, { behavior: "deny", message: "поздно" }), false);
  } finally {
    await registerOfflineProviders();
  }
});

test("(i) approval: deny → denied by the user, the provider is told and the run still completes", async () => {
  const provider = approvalProvider();
  await onlyProvider(provider);
  try {
    const s = chat();
    const mark = currentSeq();
    submit({ sessionId: s, text: "запусти тесты" });
    await untilPending(s);
    assert.equal(await decideApproval(approvalOf(s)!.id, { behavior: "deny", message: "Не сейчас" }), true);
    const answer = await settled(s);
    assert.equal(answer.status, "done", "a denial ends the wait, not the run");
    // who decided is recorded explicitly; the user's reason goes to the provider, not over the card's detail
    const denied = announcedApprovals(mark).at(-1)!;
    assert.equal(denied.state, "denied");
    assert.equal(denied.decidedBy, "user");
    assert.equal(denied.detail, "Run the test suite");
    assert.equal(denied.scope, undefined);
    assert.deepEqual(provider.decisions.map((d) => ({ behavior: d.behavior, message: d.behavior === "deny" ? d.message : undefined })), [{ behavior: "deny", message: "Не сейчас" }], "the provider received the denial");
    assert.equal((answer.parts[2] as { text: string }).text, "Пропущено.");
    assert.ok(answer.run!.steps.some((st) => st.kind === "approval" && st.status === "denied"));
    assert.equal(answer.run!.status, "done");
  } finally {
    await registerOfflineProviders();
  }
});

test("(i) approval: stopping the run while it waits denies the card on the system's behalf", async () => {
  const provider = approvalProvider();
  await onlyProvider(provider);
  try {
    const s = chat();
    const mark = currentSeq();
    submit({ sessionId: s, text: "запусти тесты" });
    await untilPending(s);
    assert.equal(stopRun(s), true);
    const answer = await settled(s);
    assert.equal(answer.status, "stopped");
    assert.equal(answer.run?.status, "stopped");
    const denied = announcedApprovals(mark).at(-1)!;
    assert.equal(denied.state, "denied");
    assert.equal(denied.decidedBy, "system");
    assert.deepEqual(provider.decisions, [], "a stopped run never lets the tool run");
    assert.equal(await decideApproval(denied.id, { behavior: "allow", scope: "once" }), false, "too late");
  } finally {
    await registerOfflineProviders();
  }
});

test("approval: the stored card records who decided (state, decidedBy, scope)", async () => {
  const provider = approvalProvider();
  await onlyProvider(provider);
  try {
    // The API lets the user type a reason for a denial. It must not be mistaken for the timer.
    const s = chat();
    submit({ sessionId: s, text: "запусти тесты" });
    await untilPending(s);
    assert.equal(await decideApproval(approvalOf(s)!.id, { behavior: "deny", message: "Сейчас не время" }), true);
    await settled(s);
    assert.equal(approvalOf(s)!.state, "denied");
    assert.equal(approvalOf(s)!.decidedBy, "user", "the user denied it, in their own words");
    assert.equal(approvalOf(s)!.detail, "Run the test suite", "the deny reason is not written over the card's detail");
  } finally {
    await registerOfflineProviders();
  }
});

/* ── (j) pickAgent ── */

test("(j) pickAgent: a room answers with the mentioned member, else with the first one", async () => {
  const nik = createAgent({ name: "Ник" });
  const anna = createAgent({ name: "Анна" });
  try {
    const s = createSession({ kind: "room", memberIds: [nik.id, anna.id] }).id;
    const noMention = await ask(s, "никогда так не делай");
    assert.equal(noMention.answer.agentId, nik.id, "without @ the first member answers");
    // "ник" inside a word is not a mention
    const toAnna = await ask(s, "@Анна привет");
    assert.equal(toAnna.answer.agentId, anna.id);
    const caseInsensitive = await ask(s, "Спасибо, @НИК!");
    assert.equal(caseInsensitive.answer.agentId, nik.id);
    const midSentence = await ask(s, "передай @Анна что-нибудь");
    assert.equal(midSentence.answer.agentId, anna.id);
    // a stranger or a prefix of a name is no mention
    assert.equal((await ask(s, "@Петя ты где?")).answer.agentId, nik.id);
    assert.equal((await ask(s, "@Анн это не ты")).answer.agentId, nik.id);
    // a 1:1 chat always answers with its agent
    const direct = createSession({ kind: "chat", agentId: anna.id }).id;
    assert.equal((await ask(direct, "@Ник привет")).answer.agentId, anna.id);
  } finally {
    deleteAgent(nik.id);
    deleteAgent(anna.id);
  }
});

/* ── error paths ── */

test("error paths: no agent, missing provider, no provider at all", async () => {
  // the chat points at an agent that does not exist
  const orphan = chat("agent_ghost");
  const { answer } = await ask(orphan, "есть кто?");
  assert.equal(answer.status, "error");
  assert.equal(answer.error?.code, "no-agent");
  assert.equal(answer.agentId, undefined);
  assert.equal(answer.run, undefined);
  assert.equal(activeRunFor(orphan), undefined);

  // a room whose members are all gone
  const empty = createSession({ kind: "room", memberIds: ["agent_ghost"] }).id;
  assert.equal((await ask(empty, "алло")).answer.error?.code, "no-agent");

  // the configured default engine is not registered
  registerNoProviders();
  await detectNothing();
  try {
    assert.equal((await ask(chat(), "вопрос")).answer.error?.code, "provider-unavailable");
    // no default and nothing registered
    updateSettings({ defaultProviderId: "" });
    assert.equal((await ask(chat(), "вопрос")).answer.error?.code, "no-provider");
  } finally {
    await registerOfflineProviders();
  }

  // bad input
  const s = chat();
  assert.throws(() => submit({ sessionId: s, text: "   " }), isEngineError, "an empty message is not stored");
  assert.throws(() => submit({ sessionId: s, text: "x".repeat(60_001) }), isEngineError);
  const missing = (err: unknown): boolean => err instanceof Error && (err as { code?: unknown }).code === "session";
  assert.throws(() => submit({ sessionId: "s_nope", text: "привет" }), missing);
  assert.deepEqual(threadOf(s), []);
});

async function registerNoProviders(): Promise<void> {
  const { registerProviders } = await import("../src/daemon/providers/index.ts");
  registerProviders([]);
}

async function detectNothing(): Promise<void> {
  const { detectProviders } = await import("../src/daemon/providers/index.ts");
  await detectProviders(true);
}

test("queue: overflow is rejected before storing a message", async () => {
  let releases = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const gated = new InlineProvider("gated", async function* ({ signal }) {
    yield { type: "text", text: "…" };
    releases++;
    await Promise.race([gate, new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))]);
    return { finish: signal.aborted ? "aborted" : "stop" };
  });
  await onlyProvider(gated);
  try {
    const s = chat();
    const stored: string[] = [];
    for (let i = 0; i < 11; i++) stored.push(submit({ sessionId: s, text: `сообщение ${i}` }).id);
    assert.equal(queueFor(s), 10);
    assert.equal(gated.calls.length, 1, "the first message runs, ten wait");
    const before = threadOf(s).map((m) => m.id);
    assert.throws(() => submit({ sessionId: s, text: "keep this draft" }), { code: "queue-full" });
    assert.deepEqual(threadOf(s).map((m) => m.id), before);
    stopRun(s);
    await waitFor(() => !isBusy(s), 8000, "the run to stop");
    assert.equal(queueFor(s), 0);
    assert.equal(threadOf(s).filter((m) => m.role === "assistant").length, 1);
    assert.ok(stored.every((id) => getMessage(s, id)));
    open();
  } finally {
    await registerOfflineProviders();
  }
});


test("text fallback retries one pre-output rate limit and keeps the reason in the run log", async () => {
  const limited = new InlineProvider("limited", async function* () {
    return { finish: "error", error: { code: "rate-limit", message: "429" } };
  }, { agentic: false, kind: "api" });
  const reserve = new InlineProvider("reserve", async function* () {
    yield { type: "text", text: "Backup answer" };
    return { finish: "stop" };
  }, { agentic: false, kind: "api" });
  await useProviders([limited, reserve]);
  const agent = createAgent({ name: "With reserve", providerId: "limited", fallback: { providerId: "reserve" } });
  try {
    const { answer } = await ask(chat(agent.id), "hello");
    assert.equal(answer.run?.providerId, "reserve");
    assert.equal(answer.status, "done");
    assert.equal(limited.calls.length, 1);
    assert.equal(reserve.calls.length, 1);
    assert.ok(answer.run?.steps.some((step) => step.kind === "note" && step.title === "Резервная модель"));
  } finally { await registerOfflineProviders(); }
});

test("chat-only cards cannot use a registered tool CLI", async () => {
  const cli = new InlineProvider("local-cli", async function* () { return { finish: "stop" }; }, { kind: "subscription" });
  await onlyProvider(cli);
  const imported = createAgent({ name: "Text-only", providerId: cli.def.id, accessMode: "chat" });
  try {
    const { answer } = await ask(chat(imported.id), "hello");
    assert.equal(answer.error?.code, "provider-unavailable");
    assert.equal(cli.calls.length, 0);
  } finally { await registerOfflineProviders(); }
});

test("room routing helper sees no tools or history; an explicit mention bypasses it", async () => {
  const helper = new InlineProvider("route", async function* () {
    yield { type: "text", text: "2" };
    return { finish: "stop", usage: { input: 12, output: 1 } };
  }, { agentic: false, kind: "api" });
  const answerer = new InlineProvider("answer", async function* () {
    yield { type: "text", text: "OK" };
    return { finish: "stop", usage: { input: 4, output: 3 } };
  }, { agentic: false, kind: "api" });
  await useProviders([helper, answerer]);
  const lead = createAgent({ name: "Lead", providerId: "answer", helper: { providerId: "route" } });
  const second = createAgent({ name: "Reviewer", providerId: "answer" });
  try {
    const room = createSession({ kind: "room", memberIds: [lead.id, second.id] });
    const routed = await ask(room.id, "Please review this");
    assert.equal(routed.answer.agentId, second.id);
    assert.equal(routed.answer.run?.inputTokens, 16);
    assert.deepEqual(helper.calls[0]?.tools, []);
    assert.deepEqual(helper.calls[0]?.history, []);
    const tagged = await ask(room.id, "@Lead Please continue");
    assert.equal(tagged.answer.agentId, lead.id);
    assert.equal(helper.calls.length, 1);
    assert.match(answerer.calls[1]?.system ?? "", /Reviewer/);
    assert.deepEqual(answerer.calls[1]?.history.at(-1), { role: "assistant", text: "[Reviewer] OK" });
  } finally { await registerOfflineProviders(); }
});

test("room automatic handoff runs once and preserves order and authorship", async () => {
  const first = new InlineProvider("first", async function* () {
    yield { type: "text", text: "Please verify.\n@Reviewer" };
    return { finish: "stop" };
  }, { agentic: false, kind: "api" });
  const second = new InlineProvider("second", async function* () {
    yield { type: "text", text: "Verified.\n@Lead" };
    return { finish: "stop" };
  }, { agentic: false, kind: "api" });
  await useProviders([first, second]);
  const lead = createAgent({ name: "Lead", providerId: "first" });
  const reviewer = createAgent({ name: "Reviewer", providerId: "second" });
  try {
    const room = createSession({ kind: "room", memberIds: [lead.id, reviewer.id] });
    updateSession(room.id, { autoHandoff: true });
    submit({ sessionId: room.id, text: "check" });
    await waitFor(() => !isBusy(room.id), 5000, "handoff finish");
    const [user, primary, followup] = threadOf(room.id);
    assert.equal(user?.role, "user");
    assert.equal(primary?.agentId, lead.id);
    assert.equal(followup?.agentId, reviewer.id);
    assert.equal(followup?.parentId, primary?.id);
    assert.equal(first.calls.length, 1);
    assert.equal(second.calls.length, 1);
  } finally { await registerOfflineProviders(); }
});
