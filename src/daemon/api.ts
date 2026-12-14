import { companion } from "./companion.ts";
// HTTP API. Everything the UI can do goes through here; inputs are validated before they touch the stores.
import { readFileSync } from "node:fs";
import { projectRoot } from "./project.ts";
import type { Attachment, Id, Schedule, StateSnapshot } from "../shared/types.ts";
import { MAX_ATTACHMENT_TEXT } from "../shared/util.ts";
import type { ApprovalDecision } from "./providers/types.ts";
import { AgentError, agentToCard, createAgent, deleteAgent, getAgent, importCard, listAgents, updateAgent } from "./store/agents.ts";
import { QueueFullError, activeRunFor, activeRuns, decideApproval, editAndResend, pendingApprovals, queueFor, regenerate, stopRun, submit } from "./engine/engine.ts";
import { currentSeq } from "./bus.ts";
import { dataDir } from "./paths.ts";
import { detectProviders, getProvider, providerInfos, refreshProvider } from "./providers/index.ts";
import { deleteSecret, hasSecret, setSecret } from "./secrets.ts";
import { createSkill, deleteSkill, listSkills, skillToMarkdown } from "./skills/registry.ts";
import { finishOnboarding, getConfig, setProviderConfig, updateSettings } from "./store/config.ts";
import { SessionConflict, SessionError, branchesOf, createSession, deleteSession, getMessage, getSession, listSessions, searchMessages, setFocus, setHead, threadOf, updateSession } from "./store/sessions.ts";
import { decodeCard, previewCard, shareCard } from "./store/card-share.ts";
import { acceptInstallReceipt, installReceipt } from "./store/card-installs.ts";
import { addRoutine, pauseAgentRoutines, pauseRoutine, removeRoutine, routinesSnapshot, runRoutine, setRoutineTime } from "./routines/scheduler.ts";
import { snapshot } from "./store/usage.ts";
import { HttpError, expectBool, expectId, expectNumber, expectObject, expectString, Router } from "./router.ts";

export const APP_VERSION: string = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL("package.json", projectRoot), "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

export interface AppState {
  artifactOrigin: string;
}

export function buildState(extra: AppState): StateSnapshot {
  const activeRunBySession: Record<Id, StateSnapshot["activeRunBySession"][string]> = {};
  for (const run of activeRuns()) activeRunBySession[run.sessionId] = run;
  const routines = routinesSnapshot();
  return {
    app: { name: "GlassBot", version: APP_VERSION, platform: process.platform, dataDir: dataDir(), artifactOrigin: extra.artifactOrigin },
    onboarded: getConfig().onboardingDone,
    agents: listAgents(),
    sessions: listSessions(),
    activeRunBySession,
    pendingApprovals: pendingApprovals(),
    eventSeq: currentSeq(),
    providers: providerInfos(),
    routines: routines.routines,
    routineRuns: routines.runs,
    skills: listSkills(),
    settings: { ...getConfig().settings },
    usage: snapshot(),
  };
}

/* ── validators ── */

const MAX_ATTACHMENTS = 8;

function parseAttachments(v: unknown): Attachment[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new HttpError(400, "Некорректное поле: attachments", "validation");
  if (v.length > MAX_ATTACHMENTS) throw new HttpError(400, `Не больше ${MAX_ATTACHMENTS} файлов`, "validation");
  const out: Attachment[] = [];
  for (const raw of v) {
    const a = expectObject(raw, "attachment");
    const name = expectString(a.name, "имя файла", { required: true, max: 160 });
    const size = expectNumber(a.size, "размер файла", { min: 0, max: 50 * 1024 * 1024 });
    if (a.kind === "image") throw new HttpError(400, "Этот выпуск поддерживает только текстовые вложения", "unsupported-attachment");
    if (typeof a.text !== "string" || !a.text.trim() || a.text.length > MAX_ATTACHMENT_TEXT) {
      throw new HttpError(400, `Текст вложения должен содержать от 1 до ${MAX_ATTACHMENT_TEXT} символов`, "validation");
    }
    out.push({ name, size, kind: "file", text: a.text });
  }
  return out;
}

function checkProvider(id: string): void {
  if (!getProvider(id)) throw new HttpError(404, "Провайдер не найден", "not-found");
}

function parseSchedule(raw: unknown): Schedule {
  const b = expectObject(raw, "schedule");
  if (b.kind === "daily") {
    const time = expectString(b.time, "time", { required: true, max: 5 });
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new HttpError(400, "Нужно время в формате ЧЧ:ММ", "validation");
    return { kind: "daily", time };
  }
  if (b.kind === "interval") return { kind: "interval", everyMin: Math.round(expectNumber(b.everyMin, "everyMin", { min: 15, max: 10080 })) };
  throw new HttpError(400, "Выберите ежедневный запуск или интервал", "validation");
}

/* ── routes ── */

export function createApi(extra: AppState): Router {
  const r = new Router();
  const state = (): StateSnapshot => buildState(extra);

  r.get("/api/health", () => ({ ok: true, app: "glasshouse", version: APP_VERSION, pid: process.pid }));
  r.get("/api/state", state);
  r.post("/api/companion", ctx => companion(expectObject(ctx.body)));

  /* sessions */
  r.post("/api/sessions", (ctx) => {
    const b = expectObject(ctx.body);
    const kind = b.kind === "room" ? "room" : "chat";
    const agentId = b.agentId !== undefined ? expectId(b.agentId, "agentId") : undefined;
    const memberIds = Array.isArray(b.memberIds) ? b.memberIds.map((x) => expectId(x, "memberIds")).slice(0, 8) : undefined;
    if (kind === "chat" && !agentId) throw new HttpError(400, "Для чата нужен агент", "validation");
    if (kind === "room" && (!memberIds || memberIds.length < 2)) throw new HttpError(400, "Для комнаты нужно минимум два агента", "validation");
    // a chat without a title is the agent's inbox: there is exactly one per agent
    const title = b.title ? expectString(b.title, "title", { max: 80 }) : undefined;
    if (kind === "chat" && !title) {
      const inbox = listSessions().find((x) => x.kind === "chat" && x.agentId === agentId && !x.title);
      if (inbox) return { session: inbox, messages: threadOf(inbox.id) };
    }
    const s = createSession({ kind, agentId, memberIds, title });
    return { session: s, messages: [] };
  });

  r.patch("/api/sessions/:id", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const b = expectObject(ctx.body);
    const patch: Parameters<typeof updateSession>[1] = {};
    if (b.title !== undefined) patch.title = expectString(b.title, "title", { max: 80 }) || undefined;
    if (b.pinned !== undefined) patch.pinned = expectBool(b.pinned, "pinned");
    if (b.autoHandoff !== undefined && getSession(id).kind === "room") patch.autoHandoff = expectBool(b.autoHandoff, "autoHandoff");
    if (b.memberIds !== undefined) patch.memberIds = (Array.isArray(b.memberIds) ? b.memberIds : []).map((x) => expectId(x, "memberIds")).slice(0, 8);
    return { session: updateSession(id, patch) };
  });

  r.delete("/api/sessions/:id", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    if (activeRunFor(id)) stopRun(id);
    await deleteSession(id);
    return { ok: true };
  });

  r.get("/api/sessions/:id/messages", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const messages = threadOf(id);
    return { session: getSession(id), messages, branches: branchesOf(id, messages) };
  });

  r.post("/api/focus", (ctx) => {
    const b = expectObject(ctx.body);
    setFocus(b.sessionId === null || b.sessionId === undefined ? null : expectId(b.sessionId, "sessionId"));
    return { ok: true };
  });

  r.post("/api/sessions/:id/messages", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const b = expectObject(ctx.body);
    const text = expectString(b.text, "text", { max: 60_000 });
    const attachments = parseAttachments(b.attachments);
    const message = submit({
      sessionId: id,
      text,
      attachments,
      ...(b.expectedParent === null ? { expectedParent: null } : b.expectedParent !== undefined ? { expectedParent: expectId(b.expectedParent, "expectedParent") } : {}),
    });
    return { message, queued: queueFor(id) + (activeRunFor(id) ? 1 : 0) };
  });

  r.post("/api/sessions/:id/stop", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    return { stopped: stopRun(id) };
  });

  r.post("/api/sessions/:id/regenerate", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const b = expectObject(ctx.body);
    regenerate(id, expectId(b.messageId, "messageId"));
    return { ok: true };
  });

  r.post("/api/sessions/:id/edit", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const b = expectObject(ctx.body);
    const message = editAndResend(id, expectId(b.messageId, "messageId"), expectString(b.text, "text", { max: 60_000 }), parseAttachments(b.attachments));
    return { message };
  });

  r.post("/api/sessions/:id/branch", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const b = expectObject(ctx.body);
    const messageId = expectId(b.messageId, "messageId");
    if (activeRunFor(id)) throw new HttpError(409, "Дождитесь окончания текущего ответа", "busy");
    if (!getMessage(id, messageId)) throw new HttpError(404, "Сообщение не найдено", "not-found");
    setHead(id, messageId);
    const messages = threadOf(id);
    return { session: getSession(id), messages, branches: branchesOf(id, messages) };
  });

  r.get("/api/search", (ctx) => {
    const q = (ctx.query.get("q") ?? "").slice(0, 200);
    return { hits: searchMessages(q) };
  });

  r.post("/api/approvals/:id", async (ctx) => {
    const b = expectObject(ctx.body);
    if (b.behavior !== "allow" && b.behavior !== "deny") throw new HttpError(400, "Укажите решение для запроса", "validation");
    if (b.scope !== undefined && b.scope !== "once") throw new HttpError(400, "Разрешение действует на одно действие", "validation");
    const decision: ApprovalDecision = b.behavior === "allow"
      ? { behavior: "allow", scope: "once" }
      : { behavior: "deny", message: expectString(b.message, "message", { max: 300 }) || "The user declined this action. Do not retry it; continue another way or stop." };
    if (!(await decideApproval(ctx.params.id!, decision))) throw new HttpError(404, "Запрос уже не активен", "not-found");
    return { ok: true };
  });

  /* agents */
  r.post("/api/agents", (ctx) => createAgent(expectObject(ctx.body)));
  r.post("/api/agents/import", (ctx) => {
    const agent = importCard(typeof ctx.body === "string" ? decodeCard(ctx.body.trim()) : ctx.body);
    return { ...agent, installReceipt: installReceipt(agent.installedCardSource) };
  });
  r.post("/api/agents/card-preview", (ctx) => previewCard(ctx.body));
  r.get("/api/agents/:id/share", (ctx) => {
    const agent = getAgent(expectId(ctx.params.id, "id"));
    if (!agent) throw new HttpError(404, "Агент не найден", "not-found");
    return shareCard(agent);
  });
  r.post("/api/agents/:id/share/confirm", (ctx) => {
    const agent = getAgent(expectId(ctx.params.id, "id"));
    if (!agent) throw new HttpError(404, "Агент не найден", "not-found");
    acceptInstallReceipt(agent.id, expectString(expectObject(ctx.body).receipt, "receipt", { max: 220 }));
    return shareCard(agent);
  });
  r.patch("/api/agents/:id", (ctx) => updateAgent(expectId(ctx.params.id, "id"), expectObject(ctx.body)));
  r.delete("/api/agents/:id", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    if (listSessions().some((s) => s.kind === "chat" && s.agentId === id && activeRunFor(s.id))) throw new HttpError(409, "Агент сейчас отвечает — остановите его и повторите", "busy");
    // the UI confirms "delete the agent and its chats" beforehand
    for (const s of listSessions()) {
      if (s.kind === "chat" && s.agentId === id) await deleteSession(s.id);
      else if (s.memberIds?.includes(id)) await updateSession(s.id, { memberIds: s.memberIds.filter((m) => m !== id) });
    }
    deleteAgent(id);
    pauseAgentRoutines(id);
    return { ok: true };
  });
  r.get("/api/agents/:id/card", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const agent = listAgents().find((a) => a.id === id);
    if (!agent) throw new HttpError(404, "Агент не найден", "not-found");
    return agentToCard(agent, { includeMemory: ctx.query.get("memory") === "1" && agent.memory.enabled });
  });

  /* providers */
  r.get("/api/providers", () => providerInfos());
  r.post("/api/providers/detect", () => detectProviders(true));
  r.post("/api/providers/:id/refresh", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    checkProvider(id);
    return (await refreshProvider(id)) ?? null;
  });
  r.post("/api/providers/:id/test", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const p = getProvider(id);
    if (!p) throw new HttpError(404, "Провайдер не найден", "not-found");
    return p.test();
  });
  r.get("/api/providers/:id/models", async (ctx) => {
    const p = getProvider(expectId(ctx.params.id, "id"));
    if (!p) throw new HttpError(404, "Провайдер не найден", "not-found");
    return { models: await p.listModels() };
  });
  r.put("/api/providers/:id/config", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    checkProvider(id);
    const b = expectObject(ctx.body);
    const baseUrl = b.baseUrl !== undefined ? expectString(b.baseUrl, "baseUrl", { max: 500 }) : undefined;
    if (baseUrl) {
      let u: URL;
      try { u = new URL(baseUrl); } catch { throw new HttpError(400, "Некорректный адрес API", "validation"); }
      const local = u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname);
      if (u.protocol !== "https:" && !local) throw new HttpError(400, "Адрес API должен начинаться с https:// (http:// — только для localhost)", "validation");
    }
    setProviderConfig(id, {
      ...(b.baseUrl !== undefined ? { baseUrl } : {}),
      ...(b.model !== undefined ? { model: expectString(b.model, "model", { max: 160 }) } : {}),
      ...(b.label !== undefined ? { label: expectString(b.label, "label", { max: 60 }) } : {}),
    });
    return { ok: true };
  });
  r.put("/api/providers/:id/key", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    checkProvider(id);
    const key = expectString(expectObject(ctx.body).key, "key", { max: 500 });
    await setSecret(id, key);
    void refreshProvider(id);
    return { ok: true, hasKey: !!key };
  });
  r.delete("/api/providers/:id/key", async (ctx) => {
    const id = expectId(ctx.params.id, "id");
    checkProvider(id);
    await deleteSecret(id);
    void refreshProvider(id);
    return { ok: true };
  });
  r.get("/api/providers/:id/has-key", async (ctx) => ({ hasKey: await hasSecret(expectId(ctx.params.id, "id")) }));

  /* skills */
  r.post("/api/skills", (ctx) => {
    const b = expectObject(ctx.body);
    const markdown = typeof b.markdown === "string" && b.markdown.trim()
      ? b.markdown.slice(0, 21_000)
      : skillToMarkdown(
          { name: expectString(b.name, "name", { required: true, max: 60 }), description: expectString(b.description, "description", { max: 240 }), icon: expectString(b.icon, "icon", { max: 40 }) || undefined },
          expectString(b.body, "body", { required: true, max: 20_000 }),
        );
    return createSkill(markdown);
  });
  r.delete("/api/skills/:id", (ctx) => {
    deleteSkill(expectId(ctx.params.id, "id"));
    return { ok: true };
  });

  r.post("/api/routines", (ctx) => {
    const body = expectObject(ctx.body);
    return addRoutine(expectId(body.agentId, "agentId"), expectString(body.title, "title", { required: true, max: 80 }),
      expectString(body.prompt, "prompt", { required: true, max: 8000 }), parseSchedule(body.schedule));
  });
  r.patch("/api/routines/:id", (ctx) => {
    const id = expectId(ctx.params.id, "id");
    const body = expectObject(ctx.body);
    return body.schedule ? setRoutineTime(id, parseSchedule(body.schedule)) : pauseRoutine(id, expectBool(body.enabled, "enabled"));
  });
  r.delete("/api/routines/:id", (ctx) => removeRoutine(expectId(ctx.params.id, "id")));
  r.post("/api/routines/:id/run", (ctx) => runRoutine(expectId(ctx.params.id, "id")));

  /* settings */
  r.patch("/api/settings", (ctx) => {
    return { settings: updateSettings(expectObject(ctx.body)) };
  });
  r.post("/api/onboarding", () => {
    finishOnboarding();
    return { ok: true };
  });

  return r;
}

/** Converts store/engine errors into HTTP responses. */
export function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof QueueFullError) return new HttpError(429, err.message, err.code);
  if (err instanceof SessionConflict) return new HttpError(409, err.message, err.code);
  if (err instanceof AgentError || err instanceof SessionError) return new HttpError(400, err.message, err.code);
  if (err instanceof Error) {
    if (err.message.includes("Чат не найден") || err.message.includes("Агент не найден")) return new HttpError(404, err.message, "not-found");
    return new HttpError(400, err.message, "engine");
  }
  return new HttpError(500, "Внутренняя ошибка", "internal");
}

