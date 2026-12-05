// One message: a right-aligned bubble for the user, an avatar-headed answer for the agent. Actions sit below.
import { useState } from "preact/hooks";
import type { ComponentChild } from "preact";
import type { Agent, BranchInfo, Message, Part, PhaseCode } from "../../shared/types.ts";
import { Avatar } from "../components/Avatar.tsx";
import { Icon } from "../components/Icon.tsx";
import { Button, IconButton, TextField } from "../components/primitives.tsx";
import { Menu, type MenuItem } from "../components/overlay.tsx";
import { AttachmentList, MessageParts } from "./Parts.tsx";
import { editAndResend, messageText, providerById, regenerate, switchBranch, ui } from "../state/store.ts";
import { copyText } from "../lib/clipboard.ts";
import { t } from "../lib/i18n.ts";
import { duration, money, timeLabel, tokens } from "../lib/format.ts";
import { memo } from "../lib/memo.ts";
import { phaseText } from "../lib/phases.ts";

type ArtifactPart = Extract<Part, { type: "artifact" }>;

export interface RowProps {
  message: Message;
  /** who answered (assistant messages) */
  agent?: Agent;
  branch?: BranchInfo;
  /** last assistant answer of the thread: may be regenerated */
  last: boolean;
  /** its run is in progress */
  live: boolean;
  /** what the run is doing right now (while live) */
  phase?: PhaseCode;
  onPreview: (part: ArtifactPart) => void;
  onChoose: (label: string) => void;
}

const hasContent = (m: Message): boolean =>
  m.parts.some((p) => (p.type === "text" || p.type === "reasoning" ? !!p.text : p.type === "tool" || p.type === "approval" || p.type === "artifact" || p.type === "proposal"));

function useCopy(text: string): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };
  return [copied, copy];
}

function CopyButton({ text }: { text: string }) {
  const [copied, copy] = useCopy(text);
  return <IconButton icon={copied ? "check" : "copy"} size={26} iconSize={14} disabled={!text} label={copied ? t("Copied", "Скопировано") : t("Copy", "Копировать")} onClick={copy} />;
}

/* ── version switcher ── */

function BranchButton({ branch, messageId }: { branch: BranchInfo; messageId: string }) {
  const items: MenuItem[] = branch.options.map((o, i) => ({
    checked: o.id === messageId,
    label: (
      <span class="branch-opt">
        <span class="branch-name">
          {t("Version", "Версия")} {i + 1}
          {o.edited ? ` · ${t("edited", "изменён")}` : ""}
        </span>
        <span class="branch-preview u-truncate">
          {o.preview || (o.status === "error" ? t("Failed", "Ошибка") : o.status === "stopped" ? t("Stopped", "Остановлено") : "…")}
        </span>
      </span>
    ),
    onSelect: () => {
      if (o.id !== messageId) void switchBranch(o.id);
    },
  }));
  return (
    <Menu
      items={items}
      align="start"
      header={t("Versions", "Версии")}
      trigger={({ toggle }) => (
        <button type="button" class="branch-btn" aria-label={t("Switch version", "Переключить версию")} onClick={toggle}>
          <Icon name="git-branch" size={13} />
          <span>
            {branch.index + 1}/{branch.total}
          </span>
        </button>
      )}
    />
  );
}

/* ── user ── */

function UserRow({ message: m, branch }: RowProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const text = messageText(m);
  const attachments = m.parts.flatMap((p) => (p.type === "attachments" ? p.items : []));

  const save = (): void => {
    const next = value.trim();
    if (!next || next === text) {
      setEditing(false);
      return;
    }
    void editAndResend(m.id, next).then(() => setEditing(false));
  };

  return (
    <div class={`msg msg-user${m.status === "queued" ? " is-queued" : ""}`} id={m.id}>
      <div class="msg-user-inner">
        {editing ? (
          <div class="edit-box">
            <TextField value={value} rows={8} autoFocus onInput={setValue} onEnter={save} onKeyDown={(e) => e.key === "Escape" && setEditing(false)} />
            <div class="edit-actions">
              <span class="u-caption">{t("Edits branch the conversation", "Правка создаёт новую ветку разговора")}</span>
              <span class="u-grow" />
              <Button size="sm" onClick={() => setEditing(false)}>
                {t("Cancel", "Отмена")}
              </Button>
              <Button size="sm" variant="primary" icon="arrow-up" disabled={!value.trim()} onClick={save}>
                {t("Send", "Отправить")}
              </Button>
            </div>
          </div>
        ) : (
          <div class="bubble-user">
            <AttachmentList items={attachments} />
            {text ? <div class="bubble-user-text">{text}</div> : null}
          </div>
        )}
        <div class="msg-actions">
          <span class="msg-time">
            {m.status === "queued" ? <span class="msg-queued">{t("Queued", "В очереди")}</span> : m.status === "stopped" ? t("Stopped", "Остановлено") : timeLabel(m.createdAt)}
          </span>
          <IconButton
            icon="pencil"
            size={26}
            iconSize={14}
            label={t("Edit", "Изменить")}
            disabled={m.status === "queued"}
            onClick={() => {
              setValue(text);
              setEditing(true);
            }}
          />
          {branch ? <BranchButton branch={branch} messageId={m.id} /> : null}
        </div>
      </div>
    </div>
  );
}

/* ── agent ── */

function BotRow({ message: m, agent, branch, last, live, phase, onPreview, onChoose }: RowProps) {
  const [details, setDetails] = useState(false);
  const text = messageText(m);
  const openAgent = (): void => {
    if (agent) ui.editor.value = { agentId: agent.id };
  };
  const waiting = live && !hasContent(m);
  const run = m.run;

  return (
    <div class={`msg msg-bot${last ? " is-last" : ""}${live ? " is-live" : ""}`} id={m.id}>
      <div class="msg-avatar">
        <button
          type="button"
          class="msg-avatar-btn tip"
          aria-label={agent ? `${agent.name} — ${t("settings", "настройки")}` : undefined}
          data-tip={agent ? t("Agent settings", "Настройки агента") : undefined}
          data-tip-pos="bottom"
          onClick={openAgent}
          disabled={!agent}
        >
          <Avatar visual={agent?.visual ?? { shape: "circle", color: "#a3a39f" }} size={24} live={live} />
        </button>
      </div>
      <div class="msg-main">
        <div class="msg-head">
          <button type="button" class="msg-author" onClick={openAgent} disabled={!agent}>
            {agent?.name ?? t("Assistant", "Ассистент")}
          </button>
        </div>
        {waiting ? (
          <div class="msg-waiting" role="status">
            <span class="dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span class="shimmer">{phaseText(phase)}</span>
          </div>
        ) : (
          <MessageParts parts={m.parts} streaming={live} onPreview={onPreview} onChoose={onChoose} />
        )}
        {m.error ? (
          <div class="msg-error" role="alert">
            <Icon name="circle-alert" size={14} />
            <span class="u-grow">{m.error.message}</span>
            <button type="button" class="link-btn" onClick={() => void regenerate(m.id)}>
              {t("Retry", "Повторить")}
            </button>
          </div>
        ) : null}
        {m.status === "stopped" && !m.error ? <div class="msg-stopped">{t("Stopped", "Остановлено")}</div> : null}
        <div class="msg-actions">
          <CopyButton text={text} />
          {last && !live && !m.error ? <IconButton icon="refresh-cw" size={26} iconSize={14} label={t("Regenerate", "Перегенерировать")} onClick={() => void regenerate(m.id)} /> : null}
          {branch ? <BranchButton branch={branch} messageId={m.id} /> : null}
          {run ? <IconButton icon="ellipsis" size={26} iconSize={14} label={t("Details", "Подробности")} active={details} onClick={() => setDetails(!details)} /> : null}
        </div>
        {details && run ? (
          <dl class="msg-meta">
            <dt>{t("Run", "Запуск")}</dt>
            <dd><button type="button" class="link-btn" onClick={() => {
              ui.activityRunId.value = run.id;
              ui.activityOpen.value = true;
            }}>{t("Open run log", "Открыть журнал")}</button></dd>
            <dt>{t("Answered by", "Кто ответил")}</dt>
            <dd>
              {providerById(run.providerId)?.name ?? run.providerId}
              {run.model ? ` · ${run.model.replace(/^.*\//, "")}` : ""}
            </dd>
            {run.endedAt ? (
              <>
                <dt>{t("Duration", "Длительность")}</dt>
                <dd>{duration(run.endedAt - run.startedAt)}</dd>
              </>
            ) : null}
            <dt>{t("Tokens", "Токены")}</dt>
            <dd>
              {tokens(run.inputTokens)} → {tokens(run.outputTokens)}
            </dd>
            {run.costUsd ? (
              <>
                <dt>{t("Cost", "Стоимость")}</dt>
                <dd>{money(run.costUsd)}</dd>
              </>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

/* ── system ── */

function SystemRow({ message: m }: { message: Message }) {
  return (
    <div class="msg msg-system" id={m.id}>
      <span>{messageText(m)}</span>
    </div>
  );
}

function Row(props: RowProps): ComponentChild {
  if (props.message.role === "system") return <SystemRow message={props.message} />;
  if (props.message.role === "user") return <UserRow {...props} />;
  return <BotRow {...props} />;
}

/** Re-renders only when the message object itself changed (updates are immutable) or its flags did. */
export const MessageRow = memo(
  Row,
  (a, b) =>
    a.message === b.message &&
    a.agent === b.agent &&
    a.branch === b.branch &&
    a.last === b.last &&
    a.live === b.live &&
    a.phase === b.phase &&
    a.onPreview === b.onPreview &&
    a.onChoose === b.onChoose,
);
