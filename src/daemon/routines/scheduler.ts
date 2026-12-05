import { join } from "node:path";
import type { Id, Routine, RoutineRun, Schedule } from "../../shared/types.ts";
import { newId, nextRun, truncate } from "../../shared/util.ts";
import { emit, onEvent } from "../bus.ts";
import { submit } from "../engine/engine.ts";
import { paths } from "../paths.ts";
import { AgentError, getAgent } from "../store/agents.ts";
import { readJsonSync, writeJsonSync } from "../store/json.ts";
import { createSession, findSession, textOf } from "../store/sessions.ts";

type ScheduledRoutine = Routine & { sessionId?: Id };
type Journal = { routines: ScheduledRoutine[]; runs: RoutineRun[] };
let journal: Journal = { routines: [], runs: [] };
const journalPath = () => join(paths.root(), "routines.json");
const active = new Map<Id, Id>();

function save(): void {
  writeJsonSync(journalPath(), journal);
  emit({ type: "routines.changed" });
}

export function routinesSnapshot(): Journal {
  return { routines: journal.routines, runs: journal.runs };
}

export function addRoutine(agentId: Id, title: string, prompt: string, schedule: Schedule): Routine {
  if (!getAgent(agentId)) throw new AgentError("Для расписания нужен существующий агент");
  if (journal.routines.length >= 30) throw new AgentError("Можно сохранить до 30 расписаний");
  const at = Date.now();
  const routine: ScheduledRoutine = {
    id: newId("routine"), agentId, title, prompt, schedule, enabled: true, createdAt: at, nextRunAt: nextRun(schedule, at), runCount: 0,
  };
  journal.routines.push(routine);
  save();
  return routine;
}

function getRoutine(id: Id): ScheduledRoutine {
  const item = journal.routines.find((routine) => routine.id === id);
  if (!item) throw new AgentError("Расписание не найдено");
  return item;
}

export function pauseRoutine(id: Id, enabled: boolean): Routine {
  const routine = getRoutine(id);
  if (routine.enabled !== enabled) {
    routine.enabled = enabled;
    routine.nextRunAt = enabled ? nextRun(routine.schedule, Date.now()) : undefined;
    save();
  }
  return routine;
}

export function removeRoutine(id: Id): void {
  const routine = getRoutine(id);
  if (routine.lastStatus === "running") throw new AgentError("Дождитесь завершения запуска");
  journal.routines = journal.routines.filter((item) => item.id !== id);
  save();
}

export function pauseAgentRoutines(agentId: Id): void {
  const items = journal.routines.filter((item) => item.agentId === agentId && item.enabled);
  if (!items.length) return;
  for (const item of items) {
    item.enabled = false;
    item.nextRunAt = undefined;
  }
  save();
}

export function setRoutineTime(id: Id, schedule: Schedule): Routine {
  const routine = getRoutine(id);
  routine.schedule = schedule;
  routine.nextRunAt = routine.enabled ? nextRun(schedule, Date.now()) : undefined;
  save();
  return routine;
}

export function runRoutine(id: Id, now = Date.now()): RoutineRun {
  const routine = getRoutine(id);
  if (routine.lastStatus === "running") throw new AgentError("Расписание уже выполняется");
  if (active.size >= 2) throw new AgentError("Два расписания уже выполняются. Дождитесь результата");
  const run: RoutineRun = { id: newId("rr"), routineId: id, title: routine.title, at: now, status: "running" };
  const recent = journal.runs.filter((item) => item.status !== "running").slice(0, 199);
  journal.runs = [run, ...journal.runs.filter((item) => item.status === "running"), ...recent];
  routine.lastRunAt = now;
  routine.lastStatus = "running";
  routine.runCount++;
  if (routine.enabled) routine.nextRunAt = nextRun(routine.schedule, now);
  save(); // claim before sending a model request
  try {
    if (!getAgent(routine.agentId)) throw new Error("Агент удалён. Выберите другое расписание");
    const session = findSession(routine.sessionId) ?? createSession({ kind: "chat", agentId: routine.agentId, title: routine.title });
    routine.sessionId = run.sessionId = session.id;
    const sent = submit({ sessionId: session.id, text: routine.prompt, unattended: true, origin: "automation" });
    active.set(sent.id, run.id);
    save();
  } catch (err) {
    run.status = routine.lastStatus = "error";
    run.error = err instanceof Error ? err.message : "Не удалось выполнить расписание";
    save();
  }
  return run;
}

export function startScheduler(): { pauseTimer(): void; close(): void } {
  const recovered = readJsonSync<Journal>(journalPath(), { routines: [], runs: [] });
  journal = { routines: Array.isArray(recovered?.routines) ? recovered.routines : [], runs: Array.isArray(recovered?.runs) ? recovered.runs : [] };
  active.clear();
  const now = Date.now();
  for (const routine of journal.routines) {
    if (routine.lastStatus === "running") routine.lastStatus = "error";
    if (routine.enabled && (!routine.nextRunAt || routine.nextRunAt <= now)) routine.nextRunAt = nextRun(routine.schedule, now);
  }
  for (const run of journal.runs) {
    if (run.status === "running") {
      run.status = "stopped";
      run.error = "GlassBot перезапустился";
    }
  }
  if (journal.routines.length) save();

  const unsubscribe = onEvent((event) => {
    if (event.type !== "message.updated") return;
    const m = event.message;
    const requestId = m.role === "assistant" && ["done", "stopped", "error"].includes(m.status) ? m.parentId
      : m.role === "user" && m.status === "stopped" ? m.id : null;
    if (!requestId) return;
    const id = active.get(requestId);
    if (!id) return;
    active.delete(requestId);
    const run = journal.runs.find((item) => item.id === id);
    if (!run) return;
    run.messageId = m.id;
    run.status = m.status === "done" ? "ok" : m.status === "stopped" ? "stopped" : "error";
    run.durationMs = Date.now() - run.at;
    run.preview = truncate(textOf(m), 160);
    run.error = m.error?.message;
    getRoutine(run.routineId).lastStatus = run.status === "ok" ? "ok" : "error";
    save();
  });
  const timer = setInterval(() => {
    const at = Date.now();
    if (active.size >= 2) return;
    try {
      const due = journal.routines.find((routine) => routine.enabled && routine.lastStatus !== "running" && routine.nextRunAt && routine.nextRunAt <= at);
      if (due) runRoutine(due.id, at);
    } catch (err) { console.error("[routines]", err); }
  }, 5000);
  timer.unref();
  return { pauseTimer: () => clearInterval(timer), close: () => { clearInterval(timer); unsubscribe(); } };
}
