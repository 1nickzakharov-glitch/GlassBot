import { isPhone, phoneRequest, phoneSection } from "../lib/phone.ts";
// All client state lives in signals. The daemon is the source of truth: the store mirrors it,
// applies the event stream and exposes a handful of commands the views call.
import { batch, computed, signal } from "@preact/signals";
import type { Agent, Attachment, Id, Message, Part, PendingApproval, PhaseCode, ProviderInfo, Routine, RoutineRun, RunEvent, RunInfo, Session, Settings, Skill, StateSnapshot, Step } from "../../shared/types.ts";
import { localizeStarter } from "../../shared/starters.ts";
import { inkOn } from "../../shared/avatar.ts";
import { ApiError, api, type BranchInfo } from "../lib/api.ts";
import { lang, resolveLang, setLang, t } from "../lib/i18n.ts";

export type View = "chats" | "agents" | "activity" | "routines" | "skills" | "connections" | "settings";

/** Rail order. Settings sits apart, at the bottom of the rail. */
export const VIEWS: Array<{ id: View; icon: string }> = [
  { id: "chats", icon: "message-circle" },
  { id: "agents", icon: "bot" },
  { id: "activity", icon: "inbox" },
  { id: "routines", icon: "calendar-clock" },
  { id: "skills", icon: "sparkles" },
  { id: "connections", icon: "plug" },
];

export interface Toast {
  id: number;
  level: "info" | "success" | "error";
  text: string;
}

export interface SearchHit {
  sessionId: Id;
  messageId: Id;
  role: string;
  createdAt: number;
  snippet: string;
}

export const ui = {
  booted: signal(false),
  bootError: signal<string | null>(null),
  connected: signal(true),
  view: signal<View>("chats"),
  activeId: signal<Id | null>(null),
  /** mobile drawer */
  sidebarOpen: signal(false),
  activityOpen: signal(false),
  activityRunId: signal<Id | null>(null),
  /** agent editor dialog */
  shareAgentId: signal<Id | null>(null),
  editor: signal<{ agentId: Id | null } | null>(null),
  toasts: signal<Toast[]>([]),
  search: signal(""),
  hits: signal<SearchHit[] | null>(null),
  searching: signal(false),
  /** message to scroll to after the next render */
  jumpTo: signal<Id | null>(null),
  /** text to place in the composer of a chat */
  draft: signal<{ sessionId: Id; text: string } | null>(null),
  /** dialogs owned by the chat column */
  renaming: signal<Id | null>(null),
  confirmDelete: signal<Id | null>(null),
  newRoom: signal(false),
};

const storedAgents = signal<Agent[]>([]);

export const data = {
  app: signal<StateSnapshot["app"]>({ name: "GlassBot", version: "", platform: "", dataDir: "", artifactOrigin: "" }),
  onboarded: signal(true),
  agents: computed(() => storedAgents.value.map((agent) => localizeStarter(agent, lang.value))),
  sessions: signal<Session[]>([]),
  pendingApprovals: signal<PendingApproval[]>([]),
  providers: signal<ProviderInfo[]>([]),
  skills: signal<Skill[]>([]),
  routines: signal<Routine[]>([]),
  routineRuns: signal<RoutineRun[]>([]),
  settings: signal<Settings | null>(null),
  usage: signal<StateSnapshot["usage"]>({ today: 0, month: 0, inputTokens: 0, outputTokens: 0, runs: 0 }),
  messages: signal<Record<Id, Message[]>>({}),
  /** by session id → message id → sibling versions */
  branches: signal<Record<Id, Record<Id, BranchInfo>>>({}),
  /** by session id */
  runs: signal<Record<Id, RunInfo>>({}),
  /** by run id */
  steps: signal<Record<Id, Step[]>>({}),
  phases: signal<Record<Id, PhaseCode>>({}),
  queues: signal<Record<Id, number>>({}),
  /** session id → id of the agent currently answering there */
  typing: signal<Record<Id, Id | undefined>>({}),
};

/* ── derived ── */

export const activeSession = computed(() => data.sessions.value.find((s) => s.id === ui.activeId.value) ?? null);
export const activeMessages = computed(() => (ui.activeId.value ? data.messages.value[ui.activeId.value] ?? [] : []));
export const activeBranches = computed(() => (ui.activeId.value ? data.branches.value[ui.activeId.value] ?? {} : {}));
export const activeRun = computed(() => (ui.activeId.value ? data.runs.value[ui.activeId.value] : undefined));
export const agentMap = computed(() => new Map(data.agents.value.map((a) => [a.id, a])));

export function agentById(id: Id | undefined | null): Agent | undefined {
  return id ? agentMap.value.get(id) : undefined;
}

export function providerById(id: string | undefined | null): ProviderInfo | undefined {
  return id ? data.providers.value.find((p) => p.id === id) : undefined;
}

/** The engine that answers for this agent right now: its own choice, the app default, or the first working one. */
export function effectiveProvider(agent: Agent): ProviderInfo | undefined {
  const list = data.providers.value;
  const wanted = agent.providerId || data.settings.value?.defaultProviderId;
  if (agent.accessMode === "chat") {
    const text = list.filter((p) => !p.agentic || p.kind === "mock");
    const selected = text.find((p) => p.id === wanted);
    return selected ?? (!agent.providerId ? text.find((p) => p.status === "ok") : undefined);
  }
  if (wanted) return list.find((p) => p.id === wanted);
  return list.find((p) => p.kind === "subscription" && p.status === "ok") ?? list.find((p) => p.status === "ok");
}

export function effectiveModel(agent: Agent, provider?: ProviderInfo): string {
  return agent.model || (provider?.kind === "api" || provider?.kind === "local" ? provider.defaultModel : "") || provider?.models[0]?.id || "";
}

/** Every chat owned by an agent; the untitled one is the agent's inbox. */
export function chatsOf(agentId: Id): Session[] {
  return data.sessions.value.filter((s) => s.kind === "chat" && s.agentId === agentId);
}

export function inboxOf(agentId: Id): Session | undefined {
  return data.sessions.value.find((s) => s.kind === "chat" && s.agentId === agentId && !s.title);
}

export function titleOf(session: Session): string {
  if (session.title) return session.title;
  if (session.kind === "room") return (session.memberIds ?? []).map((id) => agentById(id)?.name).filter(Boolean).join(", ");
  return agentById(session.agentId)?.name ?? "";
}

export const rooms = computed(() => data.sessions.value.filter((s) => s.kind === "room"));
export const connectedCount = computed(() => data.providers.value.filter((p) => p.status === "ok").length);

/* ── small helpers ── */

let toastSeq = 0;

export function toast(level: Toast["level"], text: string): void {
  const item: Toast = { id: ++toastSeq, level, text };
  ui.toasts.value = [...ui.toasts.value.slice(-2), item];
  setTimeout(() => {
    ui.toasts.value = ui.toasts.value.filter((x) => x.id !== item.id);
  }, level === "error" ? 6000 : 3200);
}

/** Shows an error toast; network/API errors carry their own text, anything else falls back to a localized phrase. */
export function reportError(err: unknown, en = "Something went wrong", ru = "Что-то пошло не так"): void {
  const own = err instanceof ApiError || err instanceof Error ? err.message : "";
  toast("error", own || t(en, ru));
}

export function messageText(m: Message | undefined): string {
  if (!m) return "";
  return m.parts.filter((p): p is Extract<Part, { type: "text" }> => p.type === "text").map((p) => p.text).join("\n").trim();
}

function setRecord<T>(sig: { value: Record<Id, T> }, key: Id, value: T): void {
  sig.value = { ...sig.value, [key]: value };
}

function patchMessage(sessionId: Id, messageId: Id, fn: (m: Message) => Message): void {
  const list = data.messages.value[sessionId];
  if (!list) return;
  const i = list.findIndex((m) => m.id === messageId);
  if (i < 0) return;
  const next = list.slice();
  next[i] = fn(list[i]!);
  setRecord(data.messages, sessionId, next);
}

function upsertMessage(sessionId: Id, message: Message): void {
  const list = data.messages.value[sessionId];
  if (!list) return;
  const i = list.findIndex((m) => m.id === message.id);
  const next = list.slice();
  if (i >= 0) next[i] = message;
  else {
    const parent = message.role === "assistant" ? next.findIndex((m) => m.id === message.parentId) : -1;
    next.splice(parent < 0 ? next.length : parent + 1, 0, message);
  }
  setRecord(data.messages, sessionId, next);
}

export function upsertSession(session: Session): void {
  const list = data.sessions.value.slice();
  const i = list.findIndex((s) => s.id === session.id);
  if (i >= 0) list[i] = session;
  else list.unshift(session);
  data.sessions.value = list;
}

export function replaceSession(next: Session): void {
  data.sessions.value = data.sessions.value.map((s) => (s.id === next.id ? next : s));
}

/* ── event stream ── */

function partKey(p: Part): string | undefined {
  return p.type === "attachments" ? undefined : p.id;
}

function appendDelta(parts: Part[], type: "text" | "reasoning", partId: string, text: string): Part[] {
  const i = parts.findIndex((p) => p.type === type && partKey(p) === partId);
  if (i >= 0) {
    const part = parts[i] as Extract<Part, { type: "text" }> | Extract<Part, { type: "reasoning" }>;
    const next = parts.slice();
    next[i] = { ...part, text: part.text + text } as Part;
    return next;
  }
  // the delta arrived before its part: create it in place (the next full snapshot corrects the order)
  const created: Part = type === "text" ? { type: "text", id: partId, text } : { type: "reasoning", id: partId, text };
  return [...parts, created];
}

function upsertPart(parts: Part[], part: Part): Part[] {
  const id = partKey(part);
  const i = parts.findIndex((p) => (id ? partKey(p) === id : p.type === part.type));
  if (i >= 0) {
    const next = parts.slice();
    next[i] = part;
    return next;
  }
  return [...parts, part];
}

function runSessionOf(runId: Id): Id | undefined {
  for (const [sessionId, run] of Object.entries(data.runs.value)) if (run.id === runId) return sessionId;
  return undefined;
}

let lastApprovalSeq = 0;

export function applyEvent(ev: RunEvent & { seq?: number }): void {
  batch(() => {
    switch (ev.type) {
      case "approval.pending":
        if ((ev.seq ?? 0) <= lastApprovalSeq) break;
        lastApprovalSeq = ev.seq!;
        data.pendingApprovals.value = [...data.pendingApprovals.value.filter((a) => a.id !== ev.approval.id), ev.approval];
        break;
      case "approval.closed":
        if ((ev.seq ?? 0) <= lastApprovalSeq) break;
        lastApprovalSeq = ev.seq!;
        data.pendingApprovals.value = data.pendingApprovals.value.filter((a) => a.id !== ev.approvalId);
        break;
      case "message.updated":
        upsertMessage(ev.message.sessionId, ev.message);
        if (ev.message.run) setRecord(data.runs, ev.message.sessionId, ev.message.run);
        break;
      case "message.delta":
        patchMessage(ev.sessionId, ev.messageId, (m) => ({ ...m, parts: appendDelta(m.parts, ev.part, ev.partId, ev.text) }));
        break;
      case "message.part":
        patchMessage(ev.sessionId, ev.messageId, (m) => ({ ...m, parts: upsertPart(m.parts, ev.part) }));
        break;
      case "message.status":
        patchMessage(ev.sessionId, ev.messageId, (m) => ({ ...m, status: ev.status, error: ev.error }));
        break;
      case "message.removed": {
        const list = data.messages.value[ev.sessionId];
        if (list) setRecord(data.messages, ev.sessionId, list.filter((m) => m.id !== ev.messageId));
        break;
      }
      case "run.started":
        setRecord(data.runs, ev.run.sessionId, ev.run);
        setRecord(data.steps, ev.run.id, []);
        setRecord(data.phases, ev.run.id, "");
        break;
      case "run.status": {
        const sessionId = runSessionOf(ev.runId);
        const run = sessionId ? data.runs.value[sessionId] : undefined;
        if (sessionId && run) setRecord(data.runs, sessionId, { ...run, status: ev.status });
        break;
      }
      case "run.step": {
        const steps = data.steps.value[ev.runId] ?? [];
        const i = steps.findIndex((s) => s.id === ev.step.id);
        const next = steps.slice();
        if (i >= 0) next[i] = ev.step;
        else next.push(ev.step);
        setRecord(data.steps, ev.runId, next);
        break;
      }
      case "typing":
        setRecord(data.typing, ev.sessionId, ev.on ? ev.agentId : undefined);
        break;
      case "phase":
        setRecord(data.phases, ev.runId, ev.code);
        break;
      case "queue":
        setRecord(data.queues, ev.sessionId, ev.count);
        break;
      case "session.updated":
        upsertSession(ev.session);
        break;
      case "session.removed":
        data.sessions.value = data.sessions.value.filter((s) => s.id !== ev.sessionId);
        if (ui.activeId.value === ev.sessionId) ui.activeId.value = null;
        break;
      case "agents.changed":
      case "skills.changed":
      case "routines.changed":
        void refetchState();
        break;
      case "providers.changed":
        void refetchProviders();
        break;
      case "settings.changed":
        data.settings.value = ev.settings;
        if (lang.value !== resolveLang(ev.settings.language)) setLang(resolveLang(ev.settings.language));
        applyAppearance(ev.settings);
        break;
      case "usage":
        data.usage.value = ev.usage;
        break;
      case "resync":
        void resync();
        break;
      case "ui.reload":
        location.reload();
        break;
      case "toast":
        toast(ev.level, ev.text);
        break;
    }
  });
}

/* ── event stream connection ── */

const EVENT_TYPES = ["approval.pending", "approval.closed", "message.updated", "message.delta", "message.part", "message.status", "message.removed", "run.started", "run.status", "run.step", "typing", "phase", "queue", "session.updated", "session.removed", "agents.changed", "providers.changed", "skills.changed", "routines.changed", "settings.changed", "usage", "resync", "ui.reload", "toast"] as const;

let events: EventSource | null = null;
let connects = 0;

export function openEvents(since: number): void {
  if(isPhone) {
    let seq=since;
    const poll=async()=>{
      try {
        if (!document.hidden) {
          const r = await phoneRequest("GET","/api/events?since="+seq);
          if(r.status!==200) throw Error("offline");
          const page=JSON.parse(r.json) as {events: RunEvent[];seq:number};
          if (page.seq < seq || !ui.connected.value) await resync();
          else for(const e of page.events) applyEvent(e);
          seq=page.seq;
          ui.connected.value=true;
          if(Object.keys(data.runs.value).length && ui.activeId.value) await loadMessages(ui.activeId.value);
        }
      } catch {ui.connected.value=false}
      finally {setTimeout(poll,Object.keys(data.runs.value).length?900:3500)}
    };
    setTimeout(poll,900);
    return;
  }
  events?.close();
  events = new EventSource(`/api/events?since=${since}`);
  events.onopen = () => {
    ui.connected.value = true;
    // every (re)connect is followed by a cheap resync so nothing that happened in between is missed
    if (connects++ > 0) void resync();
  };
  events.onerror = () => {
    ui.connected.value = false;
  };
  for (const type of EVENT_TYPES) {
    events.addEventListener(type, (e) => {
      try {
        applyEvent(JSON.parse((e as MessageEvent).data) as RunEvent);
      } catch (err) {
        console.error("[events]", type, err);
      }
    });
  }
}

/* ── fetching ── */

let statePromise: Promise<StateSnapshot> | null = null;

/** Coalesced snapshot request: several ".changed" events in a row lead to one fetch. */
function fetchState(): Promise<StateSnapshot> {
  statePromise ??= api.state().finally(() => {
    statePromise = null;
  });
  return statePromise;
}

function refetchState(): Promise<void> {
  return fetchState()
    .then((s) => applySnapshot(s))
    .catch(() => undefined);
}

async function refetchProviders(): Promise<void> {
  try {
    data.providers.value = (await fetchState()).providers;
  } catch { /* retried by the next event */ }
}

function applySnapshot(s: StateSnapshot): void {
  batch(() => {
    data.app.value = s.app;
    data.onboarded.value = s.onboarded;
    storedAgents.value = s.agents;
    data.sessions.value = s.sessions;
    if (s.eventSeq >= lastApprovalSeq) {
      lastApprovalSeq = s.eventSeq;
      data.pendingApprovals.value = s.pendingApprovals;
    }
    data.providers.value = s.providers;
    data.skills.value = s.skills;
    data.routines.value = s.routines;
    data.routineRuns.value = s.routineRuns;
    data.settings.value = s.settings;
    data.usage.value = s.usage;
    data.runs.value = s.activeRunBySession;
    for (const run of Object.values(s.activeRunBySession)) setRecord(data.steps, run.id, run.steps);
  });
}

export async function resync(): Promise<void> {
  try {
    const s = await api.state();
    applySnapshot(s);
    const id = ui.activeId.value;
    if (id && s.sessions.some((x) => x.id === id)) await loadMessages(id);
  } catch { /* offline: the next event retries */ }
}

export async function loadMessages(id: Id): Promise<void> {
  try {
    const page = await api.messages(id);
    if (ui.activeId.value !== id) return;
    setRecord(data.messages, id, page.messages);
    setRecord(data.branches, id, page.branches);
    replaceSession(page.session);
  } catch (err) {
    reportError(err, "The chat could not be opened", "Не удалось открыть чат");
  }
}

/* ── commands ── */

export async function boot(): Promise<void> {
  try {
    const s = await api.state();
    applySnapshot(s);
    setLang(resolveLang(s.settings.language));
    applyAppearance(s.settings);
    ui.booted.value = true;
    openEvents(s.eventSeq);
    if (isPhone && phoneSection && (phoneSection === "settings" || VIEWS.some(v=>v.id===phoneSection))) {
      setView(phoneSection as View);
      return;
    }
    const remembered = localStorage.getItem("glasshouse.active");
    const target = remembered && s.sessions.some((x) => x.id === remembered) ? remembered : null;
    if (target) await openSession(target);
    else if (s.agents[0]) await openAgent(s.agents[0].id);
  } catch (err) {
    ui.bootError.value = err instanceof Error ? err.message : t("GlassBot is not responding", "GlassBot не отвечает");
    ui.booted.value = true;
  }
}

export async function openSession(id: Id): Promise<void> {
  batch(() => {
    ui.activeId.value = id;
    ui.activityRunId.value = null;
    ui.view.value = "chats";
    ui.sidebarOpen.value = false;
    ui.hits.value = null;
  });
  localStorage.setItem("glasshouse.active", id);
  void api.focus(id).catch(() => undefined);
  await loadMessages(id);
}

export async function openAgent(agentId: Id): Promise<void> {
  const inbox = inboxOf(agentId);
  if (inbox) return openSession(inbox.id);
  try {
    const { session, messages } = await api.createSession({ kind: "chat", agentId });
    upsertSession(session);
    setRecord(data.messages, session.id, messages);
    await openSession(session.id);
  } catch (err) {
    reportError(err, "The agent could not be opened", "Не удалось открыть агента");
  }
}

export async function newChat(agentId?: Id): Promise<void> {
  const id = agentId ?? activeSession.value?.agentId ?? data.agents.value[0]?.id;
  if (!id) return;
  try {
    const { session, messages } = await api.createSession({ kind: "chat", agentId: id, title: t("New chat", "Новый чат") });
    upsertSession(session);
    setRecord(data.messages, session.id, messages);
    await openSession(session.id);
  } catch (err) {
    reportError(err, "The chat could not be created", "Не удалось создать чат");
  }
}

export async function newRoom(memberIds: Id[]): Promise<void> {
  if (memberIds.length < 2) return;
  try {
    const { session, messages } = await api.createSession({ kind: "room", memberIds });
    upsertSession(session);
    setRecord(data.messages, session.id, messages);
    await openSession(session.id);
  } catch (err) {
    reportError(err, "The room could not be created", "Не удалось создать комнату");
  }
}

export async function send(text: string, attachments: Attachment[] = []): Promise<boolean> {
  const id = ui.activeId.value;
  if (!id || !activeSession.value) return false;
  const list = data.messages.value[id] ?? [];
  const expectedParent = list.length ? list[list.length - 1]!.id : null;
  try {
    await api.send(id, { text, attachments: attachments.length ? attachments : undefined, expectedParent });
    if (isPhone) await resync();
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      toast("info", err.message);
      await loadMessages(id);
    } else reportError(err, "The message was not sent", "Сообщение не отправлено");
    return false;
  }
}

export async function stop(): Promise<void> {
  const id = ui.activeId.value;
  if (!id) return;
  try { await api.stop(id); } catch (err) { reportError(err); }
}

export async function regenerate(messageId: Id): Promise<void> {
  const id = ui.activeId.value;
  if (!id) return;
  try { await api.regenerate(id, messageId); await loadMessages(id); } catch (err) { reportError(err); }
}

export async function editAndResend(messageId: Id, text: string): Promise<void> {
  const id = ui.activeId.value;
  if (!id) return;
  try { await api.edit(id, { messageId, text }); await loadMessages(id); } catch (err) { reportError(err); }
}

export async function switchBranch(messageId: Id): Promise<void> {
  const id = ui.activeId.value;
  if (!id) return;
  try {
    const page = await api.branch(id, messageId);
    setRecord(data.messages, id, page.messages);
    setRecord(data.branches, id, page.branches);
    replaceSession(page.session);
  } catch (err) { reportError(err); }
}

export async function decideApproval(approvalId: string, behavior: "allow" | "deny"): Promise<void> {
  try { await api.decide(approvalId, { behavior, scope: "once" }); } catch (err) { reportError(err, "This request is no longer active", "Запрос уже не активен"); }
}

export async function togglePin(sessionId: Id): Promise<void> {
  const s = data.sessions.value.find((x) => x.id === sessionId);
  if (!s) return;
  try {
    replaceSession((await api.updateSession(sessionId, { pinned: !s.pinned })).session);
  } catch (err) { reportError(err); }
}

export async function renameSession(sessionId: Id, title: string): Promise<void> {
  try { replaceSession((await api.updateSession(sessionId, { title: title.trim() })).session); } catch (err) { reportError(err); }
}

export async function deleteSession(sessionId: Id): Promise<void> {
  try {
    await api.deleteSession(sessionId);
    data.sessions.value = data.sessions.value.filter((s) => s.id !== sessionId);
    if (ui.activeId.value === sessionId) {
      ui.activeId.value = null;
      const first = data.agents.value[0];
      if (first) await openAgent(first.id);
    }
  } catch (err) { reportError(err); }
}

export async function runSearch(q: string): Promise<void> {
  ui.search.value = q;
  if (!q.trim()) {
    ui.hits.value = null;
    return;
  }
  ui.searching.value = true;
  try {
    const res = await api.search(q.trim());
    if (q === ui.search.value) ui.hits.value = res.hits;
  } catch {
    if (q === ui.search.value) ui.hits.value = [];
  } finally {
    ui.searching.value = false;
  }
}

export function setView(view: View): void {
  ui.view.value = view;
  ui.sidebarOpen.value = false;
}

/* agents */

export async function saveAgent(agentId: Id | null, patch: Partial<Agent>): Promise<Agent | null> {
  try {
    const agent = agentId ? await api.updateAgent(agentId, patch) : await api.createAgent(patch);
    storedAgents.value = agentId ? storedAgents.value.map((a) => (a.id === agentId ? agent : a)) : [...storedAgents.value, agent];
    return agent;
  } catch (err) {
    reportError(err);
    return null;
  }
}

export async function deleteAgent(agentId: Id): Promise<boolean> {
  try {
    await api.deleteAgent(agentId);
    storedAgents.value = storedAgents.value.filter((a) => a.id !== agentId);
    return true;
  } catch (err) {
    reportError(err);
    return false;
  }
}

export async function importAgentCard(card: unknown): Promise<{ agent: Agent; installReceipt?: string } | null> {
  try {
    const { installReceipt, ...agent } = await api.importCard(card);
    storedAgents.value = [...storedAgents.value.filter((a) => a.id !== agent.id), agent];
    return { agent, installReceipt };
  } catch (err) {
    reportError(err);
    return null;
  }
}

/* skills */

export async function createSkill(b: { name: string; description: string; body: string; icon?: string }): Promise<Skill | null> {
  try { return await api.createSkill(b); } catch (err) { reportError(err); return null; }
}

export async function deleteSkill(id: string): Promise<void> {
  try { await api.deleteSkill(id); } catch (err) { reportError(err); }
}

/* providers */

export async function detectProviders(): Promise<void> {
  try { data.providers.value = await api.detectProviders(); } catch (err) { reportError(err); }
}

export async function refreshProvider(id: string): Promise<ProviderInfo | null> {
  try {
    const fresh = await api.refreshProvider(id);
    if (fresh) data.providers.value = data.providers.value.map((p) => (p.id === id ? fresh : p));
    return fresh;
  } catch (err) {
    reportError(err);
    return null;
  }
}

export async function testProvider(id: string): Promise<{ ok: boolean; message: string } | null> {
  try { return await api.testProvider(id); } catch (err) { reportError(err); return null; }
}

export async function saveProviderConfig(id: string, b: { baseUrl?: string; model?: string; label?: string }): Promise<boolean> {
  try {
    await api.providerConfig(id, b);
    await refreshProvider(id);
    return true;
  } catch (err) { reportError(err); return false; }
}

export async function saveKey(id: string, key: string): Promise<boolean> {
  try {
    await api.setKey(id, key);
    await refreshProvider(id);
    return true;
  } catch (err) { reportError(err); return false; }
}

export async function removeKey(id: string): Promise<void> {
  try {
    await api.deleteKey(id);
    await refreshProvider(id);
  } catch (err) { reportError(err); }
}

/* appearance */

const DEFAULT_BUBBLE = "#11110f";
const systemDark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export function isDark(): boolean {
  const s = data.settings.value;
  return s ? s.theme === "dark" || (s.theme === "system" && !!systemDark?.matches) : !!systemDark?.matches;
}

export function applyAppearance(s: Settings): void {
  const root = document.documentElement;
  const dark = s.theme === "dark" || (s.theme === "system" && !!systemDark?.matches);
  root.dataset.theme = dark ? "dark" : "light";
  const custom = !!s.userBubbleColor && s.userBubbleColor !== DEFAULT_BUBBLE;
  const bubble = custom ? s.userBubbleColor : dark ? "#f2f2f0" : DEFAULT_BUBBLE;
  root.style.setProperty("--bubble-user", bubble);
  root.style.setProperty("--bubble-user-ink", custom ? inkOn(bubble) : dark ? "#0a0a0a" : "#ffffff");
  root.style.setProperty("--bubble-radius", `${s.bubbleRadius}px`);
  root.dataset.fs = s.fontSize === "M" ? "" : s.fontSize;
  root.dataset.mono = s.codeFontMono ? "1" : "";
  root.dataset.motion = s.avatarMotion ? "on" : "off";
  root.dataset.texture = s.avatarTexture ? "on" : "off";
  // remembered for the boot script, which sets the theme before first paint
  try {
    localStorage.setItem("glasshouse.theme", s.theme);
  } catch {
    // storage unavailable: the page just starts in the system theme
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0f0f0f" : "#fcfcfc");
}

systemDark?.addEventListener("change", () => {
  if (data.settings.value) applyAppearance(data.settings.value);
});

export async function saveSettings(patch: Record<string, unknown>): Promise<boolean> {
  const prev = data.settings.value;
  try {
    const r = await api.updateSettings(patch);
    data.settings.value = r.settings;
    setLang(resolveLang(r.settings.language));
    applyAppearance(r.settings);
    return true;
  } catch (err) {
    if (prev) {
      data.settings.value = prev;
      applyAppearance(prev);
    }
    reportError(err);
    return false;
  }
}
