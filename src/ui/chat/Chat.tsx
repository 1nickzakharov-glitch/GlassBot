// The chat column: header, the message stream, the composer, plus the activity and preview side panels.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CSSProperties, VNode } from "preact";
import type { Agent, Id, Part, Session, Step } from "../../shared/types.ts";
import { Avatar, AvatarStack } from "../components/Avatar.tsx";
import { Icon, Logo, type IconLike } from "../components/Icon.tsx";
import { IconButton, TextField } from "../components/primitives.tsx";
import { Confirm, Dialog, Menu, type MenuItem } from "../components/overlay.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { Composer } from "./Composer.tsx";
import { MessageRow } from "./MessageRow.tsx";
import {
  activeBranches,
  activeMessages,
  activeSession,
  agentById,
  agentMap,
  connectedCount,
  data,
  deleteSession,
  effectiveProvider,
  messageText,
  newChat,
  openAgent,
  renameSession,
  reportError,
  replaceSession,
  send,
  setView,
  stop,
  titleOf,
  togglePin,
  ui,
} from "../state/store.ts";
import { api } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import { dayKey, dayLabel, duration, money, tokens } from "../lib/format.ts";
import { providerName } from "../lib/providers.ts";
import { phaseText } from "../lib/phases.ts";
import { t } from "../lib/i18n.ts";

/* ── suggestions ── */

const SUGGEST: Record<string, [string, string, string]> = {
  "web-research": ["Research: compare the best options for …", "Исследуй: сравни лучшие варианты…", "globe"],
  writing: ["Draft a post about …", "Напиши пост о …", "pen-line"],
  "code-work": ["Review this code and suggest fixes", "Разбери этот код и предложи правки", "code"],
  summarize: ["Summarize the key points of …", "Кратко изложи суть …", "list-checks"],
  brainstorm: ["Brainstorm 10 ideas for …", "Предложи 10 идей для …", "lightbulb"],
  "data-analysis": ["Analyze this data: …", "Проанализируй данные: …", "chart-column"],
};

const DEFAULT_SUGGEST: Array<[string, string, string]> = [
  ["Plan my week", "Спланируй мою неделю", "calendar"],
  ["Explain a complex topic simply", "Объясни сложную тему просто", "book-open"],
  ["Draft a message to …", "Составь сообщение для …", "pen-line"],
  ["Help me decide between …", "Помоги выбрать между …", "lightbulb"],
];

function suggestionsFor(agent: Agent): Array<{ text: string; icon: IconLike }> {
  const picked = agent.skills.map((id) => SUGGEST[id]).filter((x): x is [string, string, string] => !!x);
  return [...picked, ...DEFAULT_SUGGEST].slice(0, 4).map(([en, ru, icon]) => ({ text: t(en, ru), icon }));
}

/* ── export ── */

function download(name: string, text: string, type = "text/markdown"): void {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportChat(session: Session): void {
  const lines = [`# ${titleOf(session)}`, ""];
  for (const m of data.messages.value[session.id] ?? []) {
    const text = m.parts
      .map((p) => (p.type === "text" ? p.text : p.type === "reasoning" ? `> ${p.text.replace(/\n/g, "\n> ")}` : p.type === "tool" ? `_${p.summary || p.name}_` : ""))
      .filter(Boolean)
      .join("\n\n");
    if (!text) continue;
    lines.push(`**${m.role === "user" ? t("You", "Вы") : (agentById(m.agentId)?.name ?? t("Assistant", "Ассистент"))}:**`, "", text, "");
  }
  const name = titleOf(session).replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "chat";
  download(`${name}.md`, lines.join("\n"));
}

/* ── header ── */

const STEP_ICON: Record<Step["kind"], IconLike> = {
  request: "arrow-up",
  reasoning: "brain",
  tool: "wrench",
  approval: "shield",
  response: "message-circle",
  error: "circle-alert",
  note: "info",
};

function isLive(run: { status: string } | undefined): boolean {
  return run?.status === "running" || run?.status === "awaiting";
}

function ChatHeader({ session, live }: { session: Session; live: boolean }) {
  const room = session.kind === "room";
  const agent = room ? undefined : agentById(session.agentId);
  const members = (session.memberIds ?? []).map((id) => agentById(id)).filter((a): a is Agent => !!a);
  const provider = agent ? effectiveProvider(agent) : undefined;
  const connected = connectedCount.value > 0;
  const named = !!session.title;

  const openSettings = (): void => {
    if (agent) ui.editor.value = { agentId: agent.id };
  };

  const items: MenuItem[] = [
    room ? { icon: "users", label: t("New room", "Новая комната"), onSelect: () => (ui.newRoom.value = true) } : { icon: "square-pen", label: t("New chat", "Новый чат"), onSelect: () => void newChat(agent?.id) },
    { icon: "activity", label: t("Show activity", "Показать активность"), onSelect: () => { ui.activityRunId.value = null; ui.activityOpen.value = true; } },
    { icon: "download", label: t("Export as Markdown", "Экспорт в Markdown"), onSelect: () => exportChat(session) },
    { icon: "copy", label: t("Copy chat", "Скопировать чат"), onSelect: () => void copyText((data.messages.value[session.id] ?? []).map(messageText).filter(Boolean).join("\n\n")) },
  ];
  if (room) {
    items.push({
      icon: "users",
      label: session.autoHandoff ? t("Turn off automatic handoff", "Выключить автопередачу") : t("Enable one automatic handoff", "Включить один автопереход"),
      onSelect: () => void api.updateSession(session.id, { autoHandoff: !session.autoHandoff }).then(({ session: next }) => replaceSession(next)).catch(reportError),
    });
  }
  if (named || room) {
    items.push(
      { icon: "pencil", label: t("Rename", "Переименовать"), onSelect: () => (ui.renaming.value = session.id) },
      { icon: session.pinned ? "pin-off" : "pin", label: session.pinned ? t("Unpin", "Открепить") : t("Pin", "Закрепить"), onSelect: () => void togglePin(session.id) },
      "sep",
      { icon: "trash-2", label: t("Delete chat", "Удалить чат"), danger: true, onSelect: () => (ui.confirmDelete.value = session.id) },
    );
  } else {
    items.push({ icon: "sliders-horizontal", label: t("Agent settings", "Настройки агента"), onSelect: openSettings });
  }

  const quota = provider?.quota?.find((window) => window.usedPercent >= 75 && (!window.resetsAt || Date.parse(window.resetsAt) > Date.now()));
  const model = agent?.model?.replace(/^.*\//, "") ?? "";
  return (
    <header class="chat-head">
      <button type="button" class="icon-btn sidebar-toggle" aria-label={t("Open sidebar", "Открыть список чатов")} onClick={() => (ui.sidebarOpen.value = true)}>
        <Icon name="panel-left" size={17} />
      </button>
      <button type="button" class={`chat-who${room ? " is-room" : ""}`} onClick={openSettings} disabled={!agent} aria-label={agent ? `${agent.name} — ${t("settings", "настройки")}` : titleOf(session)}>
        {room ? <AvatarStack visuals={members.map((m) => m.visual)} size={28} /> : <Avatar visual={agent?.visual ?? { shape: "circle", color: "#a3a39f" }} size={28} live={live} />}
        <span class="chat-who-text">
          <span class="chat-title u-truncate">{titleOf(session)}</span>
          <span class="chat-sub u-truncate">{room ? countMembers(members.length) : named ? (agent?.name ?? "") : (agent?.role ?? "")}</span>
        </span>
      </button>
      <span class="u-grow" />
      {room ? null : provider?.status === "ok" ? (
        <button type="button" class="conn-chip tip" onClick={() => setView("connections")} data-tip={[providerName(provider), model, quota ? `${quota.label} · ${Math.round(quota.usedPercent)}%` : ""].filter(Boolean).join(" · ")} data-tip-pos="bottom" aria-label={providerName(provider)}>
          <span class="conn-dot is-ok" />
          <span class="u-truncate">{providerName(provider)}{quota ? ` · ${Math.round(quota.usedPercent)}%` : ""}</span>
        </button>
      ) : (
        <button type="button" class="conn-chip is-warn" onClick={() => setView("connections")}>
          <span class="conn-dot is-warn" />
          <span>{connected ? t("Choose a model", "Выберите модель") : t("Connect a model", "Подключите модель")}</span>
        </button>
      )}
      <IconButton icon="activity" size={30} iconSize={16} active={ui.activityOpen.value} label={t("Activity", "Активность")} onClick={() => { ui.activityRunId.value = null; ui.activityOpen.value = !ui.activityOpen.value; }} />
      <Menu items={items} trigger={({ toggle }) => <IconButton icon="ellipsis" size={30} iconSize={17} label={t("Chat options", "Параметры чата")} onClick={toggle} />} />
    </header>
  );
}

function countMembers(n: number): string {
  return t(`${n} agents`, `${n} ${n % 10 === 1 && n % 100 !== 11 ? "агент" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "агента" : "агентов"}`);
}

/* ── empty states ── */

function Welcome({ agent, onPick }: { agent: Agent; onPick: (text: string) => void }) {
  return (
    <div class="welcome">
      <div class="welcome-avatar">
        <Avatar visual={agent.visual} size={92} live />
      </div>
      <h2 class="welcome-title">{t(`Hi, I'm ${agent.name}`, `Привет, я ${agent.name}`)}</h2>
      <p class="welcome-role">{agent.role}</p>
      {agent.greeting ? <p class="welcome-greeting">{agent.greeting}</p> : null}
      <div class="welcome-grid">
        {suggestionsFor(agent).map((idea, i) => (
          <button type="button" class="suggest-card" key={i} style={{ "--i": i } as CSSProperties} onClick={() => onPick(idea.text)}>
            <span class="suggest-icon">
              <Icon name={idea.icon} size={16} />
            </span>
            <span>{idea.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function NoChat() {
  return (
    <div class="nochat">
      <Logo size={44} />
      <h2>{t("Pick an agent to start", "Выберите агента, чтобы начать")}</h2>
      <p>{t("Every agent has its own chat. A new one can be started any time.", "У каждого агента свой чат. Новый можно начать в любой момент.")}</p>
      <div class="nochat-agents">
        {data.agents.value.map((a) => (
          <button key={a.id} type="button" class="nochat-agent" onClick={() => void openAgent(a.id)}>
            <Avatar visual={a.visual} size={32} />
            <span class="u-truncate">{a.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ── dialogs owned by the chat ── */

function RenameDialog({ session }: { session: Session }) {
  const [value, setValue] = useState(titleOf(session));
  const close = (): void => {
    ui.renaming.value = null;
  };
  const save = async (): Promise<void> => {
    const next = value.trim();
    if (!next) return;
    await renameSession(session.id, next);
    close();
  };
  return (
    <Dialog
      onClose={close}
      title={t("Rename chat", "Переименовать чат")}
      width={400}
      footer={
        <>
          <button type="button" class="btn btn-secondary btn-md" onClick={close}>
            {t("Cancel", "Отмена")}
          </button>
          <button type="button" class="btn btn-primary btn-md" disabled={!value.trim()} onClick={() => void save()}>
            {t("Rename", "Переименовать")}
          </button>
        </>
      }
    >
      <TextField value={value} autoFocus onInput={setValue} maxLength={80} onEnter={() => void save()} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
    </Dialog>
  );
}

function DeleteDialog({ session }: { session: Session }) {
  return (
    <Confirm
      title={t("Delete this chat?", "Удалить этот чат?")}
      body={t("The whole history will be removed. This can't be undone.", "Вся история будет удалена. Отменить не получится.")}
      confirmLabel={t("Delete", "Удалить")}
      danger
      onConfirm={() => void deleteSession(session.id)}
      onClose={() => (ui.confirmDelete.value = null)}
    />
  );
}

/* ── chat ── */

type ArtifactPart = Extract<Part, { type: "artifact" }>;
type Preview = { part: ArtifactPart; origin: string };

function Chat({ session }: { session: Session }) {
  const messages = activeMessages.value;
  const branches = activeBranches.value;
  const agents = agentMap.value;
  const run = data.runs.value[session.id];
  const active = isLive(run) ? run : undefined;
  const phase = active ? data.phases.value[active.id] : undefined;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [canJump, setCanJump] = useState(false);
  const streamRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  let lastAnswerId: Id | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "assistant") {
      lastAnswerId = messages[i]!.id;
      break;
    }
  }
  const agent = session.kind === "chat" ? agents.get(session.agentId ?? "") : undefined;

  const rows: VNode[] = [];
  let prevDay = Number.NaN;
  for (const m of messages) {
    const day = dayKey(m.createdAt);
    if (day !== prevDay) {
      rows.push(
        <div key={`day-${day}`} class="day-divider">
          <span>{dayLabel(m.createdAt)}</span>
        </div>,
      );
      prevDay = day;
    }
    rows.push(
      <MessageRow
        key={m.id}
        message={m}
        agent={m.agentId ? agents.get(m.agentId) : undefined}
        branch={branches[m.id]}
        last={m.id === lastAnswerId}
        live={active?.messageId === m.id}
        phase={phase}
        onPreview={(part) => setPreview({ part, origin: data.app.value.artifactOrigin })}
        onChoose={(label) => void send(label)}
      />,
    );
  }

  const tail = messages[messages.length - 1];
  const tailSize = tail ? tail.parts.reduce((n, p) => n + (p.type === "text" || p.type === "reasoning" ? p.text.length : 1), 0) : 0;

  // follow the stream while the user stays at the bottom; otherwise offer a jump
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    if (!messages.length) el.scrollTop = 0;
    else if (stick.current) el.scrollTop = el.scrollHeight;
    else setCanJump(true);
  }, [messages.length, tailSize]);

  // search hits land here
  const jumpTo = ui.jumpTo.value;
  useEffect(() => {
    if (!jumpTo) return;
    const el = document.getElementById(jumpTo);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("is-flash");
    setTimeout(() => el.classList.remove("is-flash"), 1600);
    ui.jumpTo.value = null;
  }, [jumpTo, messages.length]);

  const onScroll = (): void => {
    const el = streamRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    stick.current = bottom;
    if (bottom) setCanJump(false);
  };

  const jump = (): void => {
    stick.current = true;
    setCanJump(false);
    streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight, behavior: "smooth" });
  };

  return (
    <div class="chat">
      <ChatHeader session={session} live={!!active} />
      <div class="chat-body">
        <div class="stream-wrap">
          <div class="stream" ref={streamRef} onScroll={onScroll}>
            <div class="stream-inner">{messages.length ? rows : agent ? <Welcome agent={agent} onPick={(text) => (ui.draft.value = { sessionId: session.id, text })} /> : null}</div>
          </div>
          {canJump ? (
            <button type="button" class="jump-btn" onClick={jump}>
              <Icon name="chevron-down" size={14} stroke={2.4} />
              <span>{t("New messages", "Новые сообщения")}</span>
            </button>
          ) : null}
        </div>
        <Composer session={session} running={!!active} onSend={(text) => send(text)} onStop={() => void stop()} />
      </div>
      {preview ? <PreviewPanel preview={preview} onClose={() => setPreview(null)} /> : ui.activityOpen.value ? <ActivityPanel session={session} onClose={() => (ui.activityOpen.value = false)} /> : null}
      {ui.renaming.value === session.id ? <RenameDialog session={session} /> : null}
      {ui.confirmDelete.value === session.id ? <DeleteDialog session={session} /> : null}
    </div>
  );
}

export function ChatView() {
  const session = activeSession.value;
  if (!session) return <NoChat />;
  return <Chat key={session.id} session={session} />;
}

/* ── activity panel ── */

function StepRow({ step }: { step: Step }) {
  const running = step.status === "running";
  const icon: IconLike = step.status === "error" ? "circle-alert" : step.status === "denied" ? "circle-x" : STEP_ICON[step.kind];
  return (
    <li class={`step is-${step.status ?? "done"}`}>
      <span class="step-icon">
        <Icon name={running ? "loader-circle" : icon} size={14} class={running ? "spin" : undefined} />
      </span>
      <span class="step-text">
        <span class="step-title u-truncate">{step.title}</span>
        {step.detail ? <span class="step-detail">{step.detail}</span> : null}
        {step.tokens ? <span class="step-detail">{t(`about ${tokens(step.tokens)} tokens`, `около ${tokens(step.tokens)} токенов`)}</span> : null}
      </span>
      <span class="step-right">{running ? <span class="step-live" /> : step.durationMs ? duration(step.durationMs) : null}</span>
    </li>
  );
}

function ActivityPanel({ session, onClose }: { session: Session; onClose: () => void }) {
  const messages = data.messages.value[session.id] ?? [];
  const selected = ui.activityRunId.value;
  const active = data.runs.value[session.id];
  const latest = messages.findLast((m) => m.run)?.run;
  const info = selected
    ? messages.find((m) => m.run?.id === selected)?.run
    : isLive(active) ? active : latest;
  const live = isLive(info);
  const steps = live && info ? (data.steps.value[info.id] ?? info.steps) : info?.steps ?? [];
  const providerName = info ? (data.providers.value.find((p) => p.id === info.providerId)?.name ?? info.providerId) : "";

  return (
    <aside class="side-panel activity">
      <div class="side-panel-head">
        <h3>{t("Run log", "Журнал запуска")}</h3>
        <span class="u-grow" />
        <IconButton icon="x" size={28} iconSize={16} label={t("Close", "Закрыть")} onClick={onClose} />
      </div>
      {live ? (
        <div class="activity-now" role="status">
          <span class="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span class="shimmer">{phaseText(info ? data.phases.value[info.id] : undefined)}</span>
        </div>
      ) : null}
      {info && !live ? <div class={`run-outcome is-${info.status}`}>
        <Icon name={info.status === "done" ? "check" : info.status === "stopped" ? "circle-pause" : "circle-alert"} size={15} />
        {info.status === "done" ? t("Completed", "Завершён") : info.status === "stopped" ? t("Stopped", "Остановлен") : t("Failed", "Ошибка")}
      </div> : null}
      <ol class="step-list">
        {steps.map((s) => (
          <StepRow key={s.id} step={s} />
        ))}
        {!steps.length ? <li class="activity-empty">{t("The steps of an answer are shown here while it runs", "Пока агент отвечает, здесь видны его шаги")}</li> : null}
      </ol>
      {info ? (
        <dl class="activity-meta">
          <div>
            <dt>{t("Model", "Модель")}</dt>
            <dd class="u-truncate">
              {providerName}
              {info.model ? ` · ${info.model.replace(/^.*\//, "")}` : ""}
            </dd>
          </div>
          <div>
            <dt>{t("Tokens", "Токены")}</dt>
            <dd>
              {tokens(info.inputTokens)} → {tokens(info.outputTokens)}
            </dd>
          </div>
          <div>
            <dt>{t("Time", "Время")}</dt>
            <dd>{duration((info.endedAt ?? Date.now()) - info.startedAt)}</dd>
          </div>
          {info.costUsd ? (
            <div>
              <dt>{t("Cost", "Стоимость")}</dt>
              <dd>{money(info.costUsd)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {info && !live ? <button type="button" class="activity-export link-btn" onClick={() => {
        const summary = {
          schema: 1,
          status: info.status,
          durationMs: info.endedAt === undefined ? null : info.endedAt - info.startedAt,
          usage: { inputTokens: info.inputTokens, outputTokens: info.outputTokens, costUsd: info.costUsd },
          steps: steps.map(({ kind, status, durationMs }) => ({ kind, status: status ?? "done", durationMs: durationMs ?? null })),
        };
        download("glasshouse-run-summary.json", JSON.stringify(summary, null, 2), "application/json");
      }}><Icon name="download" size={15} />{t("Export metrics · JSON", "Скачать метрики · JSON")}</button> : null}
    </aside>
  );
}

/* ── artifact preview ── */

function PreviewPanel({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  const { part, origin } = preview;
  return (
    <aside class="side-panel preview">
      <div class="side-panel-head">
        <h3 class="u-truncate">{part.title}</h3>
        <span class="u-grow" />
        {part.kind === "html" ? (
          <IconButton icon="external-link" size={28} iconSize={15} label={t("Open in browser", "Открыть в браузере")} onClick={() => window.open(`${origin}/a/${part.id}.html`, "_blank", "noopener")} />
        ) : null}
        <IconButton icon="x" size={28} iconSize={16} label={t("Close", "Закрыть")} onClick={onClose} />
      </div>
      <div class="preview-body">
        {part.kind === "html" ? <iframe title={part.title} src={`${origin}/a/${part.id}.html`} sandbox="allow-scripts allow-forms allow-modals allow-popups" /> : <Markdown text={part.content} />}
      </div>
    </aside>
  );
}

