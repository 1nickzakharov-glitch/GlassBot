import { useState } from "preact/hooks";
import type { Routine, Schedule } from "../../shared/types.ts";
import { Button, Select, TextField } from "../components/primitives.tsx";
import { Confirm, Dialog } from "../components/overlay.tsx";
import { api } from "../lib/api.ts";
import { t } from "../lib/i18n.ts";
import { agentById, data, openSession, reportError } from "../state/store.ts";
import { Blank, Page, Row, Section } from "./Page.tsx";

function RoutineForm({ routine, onClose }: { routine?: Routine; onClose: () => void }) {
  const agents = data.agents.value;
  const [agentId, setAgent] = useState(routine?.agentId ?? agents[0]?.id ?? "");
  const [title, setTitle] = useState(routine?.title ?? "");
  const [prompt, setPrompt] = useState(routine?.prompt ?? "");
  const [kind, setKind] = useState(routine?.schedule.kind === "interval" ? "interval" : "daily");
  const [time, setTime] = useState(routine?.schedule.kind === "daily" ? routine.schedule.time : "09:00");
  const [interval, setInterval] = useState(routine?.schedule.kind === "interval" ? String(routine.schedule.everyMin) : "60");
  const [busy, setBusy] = useState(false);
  const validTime = kind === "daily" ? /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) : /^\d+$/.test(interval) && Number(interval) >= 15 && Number(interval) <= 10080;
  const valid = validTime && (routine || (agentId && title.trim() && prompt.trim()));
  const fields = {
    agent: t("Agent", "Агент"), title: t("Name", "Название"), prompt: t("Task", "Задача"),
    time: t("Local time", "Локальное время"), interval: t("Interval in minutes", "Интервал в минутах"),
  };
  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    const schedule: Schedule = kind === "daily" ? { kind, time } : { kind: "interval", everyMin: Number(interval) };
    try {
      if (routine) await api.updateRoutine(routine.id, { schedule });
      else await api.createRoutine({ agentId, title, prompt, schedule });
      onClose();
    } catch (err) {
      reportError(err);
      setBusy(false);
    }
  }
  return <Dialog title={routine ? t("Change schedule", "Изменить время") : t("New schedule", "Новое расписание")} onClose={onClose} width={480}
    footer={<Button variant="primary" disabled={!valid} loading={busy} onClick={() => void save()}>{t("Save", "Сохранить")}</Button>}>
    <div class="skill-form">
      {!routine ? <>
        <label>{fields.agent}<Select label={fields.agent} value={agentId} onChange={setAgent} options={agents.map((a) => ({ value: a.id, label: a.name }))} /></label>
        <label>{fields.title}<TextField ariaLabel={fields.title} value={title} onInput={setTitle} maxLength={80} /></label>
        <label>{fields.prompt}<TextField ariaLabel={fields.prompt} value={prompt} onInput={setPrompt} rows={5} maxLength={8000} /></label>
      </> : null}
      <Select label={t("Frequency", "Периодичность")} value={kind} onChange={setKind} options={[
        { value: "daily", label: t("Daily", "Ежедневно") }, { value: "interval", label: t("Interval", "По интервалу") },
      ]} />
      {kind === "daily"
        ? <label>{fields.time}<TextField ariaLabel={fields.time} value={time} onInput={setTime} type="time" /></label>
        : <label>{fields.interval}<TextField ariaLabel={fields.interval} value={interval} onInput={setInterval} type="number" /></label>}
    </div>
  </Dialog>;
}

const localDate = (date: number): string => new Date(date).toLocaleString(undefined, {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

export function RoutinesView() {
  const [form, setForm] = useState<Routine | "create" | null>(null);
  const routines = data.routines.value;
  const runs = data.routineRuns.value;
  const [busy, setBusy] = useState("");
  const [removing, setRemoving] = useState<Routine | null>(null);
  const create = () => setForm("create");
  const add = <Button variant="primary" icon="plus" disabled={!data.agents.value.length} onClick={create}>{t("New schedule", "Новое расписание")}</Button>;
  async function action(id: string, op: () => Promise<unknown>) {
    if (busy) return;
    setBusy(id);
    try { await op(); } catch (err) { reportError(err); } finally { setBusy(""); }
  }
  return <Page title={t("Schedules", "Расписания")} subtitle={t(
    "Text tasks run while GlassBot is open. Missed runs are skipped.",
    "Текстовые задачи запускаются, пока работает GlassBot. Пропущенные запуски не догоняются.",
  )} actions={routines.length ? add : undefined}>
    {routines.length ? <Section title={t("Your schedules", "Ваши расписания")}>
      {routines.map((r) => {
        const status = r.lastStatus === "running" ? t("Running", "Выполняется")
          : r.enabled && r.nextRunAt ? `${t("Next", "Следующий запуск")} · ${localDate(r.nextRunAt)}` : t("Paused", "На паузе");
        return <Row key={r.id} stacked title={r.title} text={`${agentById(r.agentId)?.name ?? "—"} · ${status}`}>
          <div class="routine-actions">
            <Button size="sm" disabled={!!busy || r.lastStatus === "running"} onClick={() => void action(r.id, () => api.runRoutine(r.id))}>{t("Run now", "Запустить")}</Button>
            <Button size="sm" onClick={() => setForm(r)}>{t("Change time", "Изменить время")}</Button>
            <Button size="sm" disabled={!!busy} onClick={() => void action(r.id, () => api.updateRoutine(r.id, { enabled: !r.enabled }))}>{r.enabled ? t("Pause", "На паузу") : t("Resume", "Возобновить")}</Button>
            <Button size="sm" variant="ghost" disabled={r.lastStatus === "running"} onClick={() => setRemoving(r)}>{t("Delete", "Удалить")}</Button>
          </div>
        </Row>;
      })}
    </Section> : <Blank icon="calendar-clock" title={t("No schedules yet", "Расписаний пока нет")} action={add} />}
    {runs.length ? <Section title={t("Recent runs", "Последние запуски")}>
      {runs.slice(0, 12).map((run) => <Row key={run.id} title={`${run.title ?? routines.find((r) => r.id === run.routineId)?.title ?? "—"} · ${localDate(run.at)}`}
        text={run.error || run.preview || (run.status === "running" ? t("Running", "Выполняется") : t("Completed", "Завершён"))}>
        {run.sessionId ? <Button size="sm" onClick={() => void openSession(run.sessionId!)}>{t("Open chat", "Открыть чат")}</Button> : null}
      </Row>)}
    </Section> : null}
    {removing ? <Confirm title={t("Delete schedule?", "Удалить расписание?")}
      body={t("Past results will remain in their chat.", "Результаты прошлых запусков останутся в чате.")}
      confirmLabel={t("Delete", "Удалить")} cancelLabel={t("Cancel", "Отмена")} danger
      onConfirm={async () => { await api.deleteRoutine(removing.id); }} onClose={() => setRemoving(null)} /> : null}
    {form ? <RoutineForm key={form === "create" ? "new" : form.id} routine={form === "create" ? undefined : form} onClose={() => setForm(null)} /> : null}
  </Page>;
}
