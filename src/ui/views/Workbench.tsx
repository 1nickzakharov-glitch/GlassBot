import { Avatar } from "../components/Avatar.tsx";
import { Icon } from "../components/Icon.tsx";
import { Button } from "../components/primitives.tsx";
import { t } from "../lib/i18n.ts";
import { agentById, data, openSession, setView, titleOf, ui } from "../state/store.ts";
import { Blank, Page, Section } from "./Page.tsx";

export function Workbench() {
  const pending = data.pendingApprovals.value;
  const running = Object.values(data.runs.value).filter((run) => run.status === "running");
  const sessions = new Map(data.sessions.value.map((session) => [session.id, session]));
  const review = async (sessionId: string, messageId: string) => {
    await openSession(sessionId);
    if (ui.activeId.value === sessionId) ui.jumpTo.value = messageId;
  };

  return (
    <Page title={t("Activity", "Активность")}>
      <Section title={t("Needs your review", "Ждут вашего решения")} flush aside={pending.length ? <span class="badge">{pending.length}</span> : null}>
        {pending.length ? <ul class="work-list">
          {pending.map((approval) => {
            const agent = agentById(approval.agentId);
            const session = sessions.get(approval.sessionId);
            return <li key={approval.id} class="row work-item is-pending">
              {agent ? <Avatar visual={agent.visual} size={28} /> : <Icon name="bot" size={24} />}
              <div class="row-text work-item-text">
                <strong>{approval.title}</strong>
                <div class="row-sub">{[agent?.name, session?.title, approval.tool].filter(Boolean).join(" · ")}</div>
              </div>
              <Button size="sm" variant="secondary" disabled={!ui.connected.value} onClick={() => void review(approval.sessionId, approval.messageId)}>{t("Review in chat", "Открыть в чате")}</Button>
            </li>;
          })}
        </ul> : <div class="work-empty">{t("No requests are waiting.", "Нет ожидающих запросов.")}</div>}
      </Section>
      {running.length ? <Section title={t("In progress", "В работе")} flush>
        <ul class="work-list">{running.map((run) => {
          const session = sessions.get(run.sessionId);
          if (!session) return null;
          return <li key={run.id} class="row work-item">
            <span class="conn-dot is-ok" aria-hidden="true" />
            <div class="row-text work-item-text"><strong>{titleOf(session)}</strong></div>
            <Button size="sm" onClick={() => void review(run.sessionId, run.messageId)}>{t("Open chat", "Открыть чат")}</Button>
          </li>;
        })}</ul>
      </Section> : pending.length ? null : <Blank icon="activity" title={t("No active runs", "Нет активных запусков")} action={
        <Button size="sm" onClick={() => setView("chats")}>{t("Back to chats", "Вернуться в чаты")}</Button>
      } />}
    </Page>
  );
}
