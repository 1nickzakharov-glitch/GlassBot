// The message box: auto-growing text, attachments, @-mentions for rooms, model picker, send / stop.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChild } from "preact";
import { mentionedAgent } from "../../shared/starters.ts";
import type { Agent, Attachment, Effort, Session } from "../../shared/types.ts";
import { Avatar, AvatarStack } from "../components/Avatar.tsx";
import { IconButton } from "../components/primitives.tsx";
import { Icon } from "../components/Icon.tsx";
import { Menu, type MenuItem } from "../components/overlay.tsx";
import { data, effectiveModel, effectiveProvider, saveAgent, toast, ui } from "../state/store.ts";
import { acceptPattern, readAttachments, skippedMessage } from "../lib/attach.ts";
import { bytes } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";

const MAX_LINES = 9;
const LINE_H = 23;
const LIST_LIMIT = 60;

const short = (id: string): string => id.replace(/^.*\//, "");

/** Match the daemon: use the first matching member in room order. */
function answeringAgent(session: Session, text: string, agents: Agent[]): Agent | undefined {
  if (session.kind === "chat") return agents.find((a) => a.id === session.agentId);
  const members = (session.memberIds ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a);
  return mentionedAgent(text, members) ?? members[0];
}

/* ── model picker ── */

const EFFORT_LABEL: Record<Effort, [string, string]> = { auto: ["Auto", "Авто"], low: ["Low", "Низкая"], medium: ["Medium", "Средняя"], high: ["High", "Высокая"] };

function effortLabel(effort: Effort): string {
  return t(...EFFORT_LABEL[effort]);
}

function ModelPicker({ session, agents, text }: { session: Session; agents: Agent[]; text: string }) {
  const [query, setQuery] = useState("");
  const agent = answeringAgent(session, text, agents);
  const providers = data.providers.value.filter((p) => agent?.accessMode !== "chat" || !p.agentic || p.kind === "mock");
  const provider = agent ? effectiveProvider(agent) : undefined;
  const model = agent ? effectiveModel(agent, provider) : "";
  const q = query.trim().toLowerCase();

  const items: MenuItem[] = [];
  for (const p of providers) {
    const usable = p.status === "ok";
    const models = p.models.filter((m) => !q || m.id.toLowerCase().includes(q) || (m.label ?? "").toLowerCase().includes(q));
    if (q && !models.length && !p.name.toLowerCase().includes(q)) continue;
    const quota = p.quota?.map((w) => `${w.label}: ${Math.round(w.usedPercent)}%`).join(" · ");
    items.push({
      header: (
        <span class="menu-head-row">
          <span>{p.name}</span>
          <span class="u-caption">{usable ? (quota || (p.kind === "subscription" ? t("subscription", "подписка") : "")) : p.detail || t("not connected", "не подключён")}</span>
        </span>
      ),
    });
    for (const m of models.slice(0, LIST_LIMIT)) {
      items.push({
        checked: agent?.providerId === p.id && agent.model === m.id,
        disabled: !usable || !agent,
        label: (
          <span class="model-opt">
            <span class="u-truncate">{m.label || short(m.id)}</span>
            {m.contextWindow ? <span class="u-caption">{Math.round(m.contextWindow / 1000)}K</span> : null}
          </span>
        ),
        onSelect: () => {
          if (agent) void saveAgent(agent.id, { providerId: p.id, model: m.id });
        },
      });
    }
    // engines without a catalog (CLI subscriptions) take the account default
    if (usable && !p.models.length) {
      items.push({
        checked: agent?.providerId === p.id && !agent?.model,
        disabled: !agent,
        label: t("Account default", "По умолчанию"),
        onSelect: () => {
          if (agent) void saveAgent(agent.id, { providerId: p.id, model: "" });
        },
      });
    }
    if (models.length > LIST_LIMIT) {
      items.push({ header: <span>{t(`${models.length - LIST_LIMIT} more — keep typing`, `ещё ${models.length - LIST_LIMIT} — уточните запрос`)}</span> });
    }
  }
  if (provider?.efforts?.length && agent) {
    items.push("sep", { header: t("Reasoning effort", "Глубина размышлений") });
    for (const effort of provider.efforts) {
      items.push({ checked: agent.effort === effort, label: effortLabel(effort), onSelect: () => void saveAgent(agent.id, { effort }) });
    }
  }

  const searchLabel = t("Search models", "Поиск моделей");
  return (
    <Menu
      items={items}
      align="end"
      header={
        <span class="picker-search">
          <Icon name="search" size={13} />
          <input type="text" value={query} placeholder={searchLabel} aria-label={searchLabel} onInput={(e) => setQuery(e.currentTarget.value)} />
        </span>
      }
      trigger={({ toggle, open }) => (
        <button type="button" class={`model-chip${open ? " is-open" : ""}`} aria-label={t("Model and effort", "Модель и усилие")} onClick={toggle}>
          <span class="u-truncate">{model ? short(model) : (provider?.name ?? t("No model", "Нет модели"))}</span>
          <Icon name="chevrons-up-down" size={12} />
        </button>
      )}
    />
  );
}

/* ── pending attachments ── */

function PendingAttachments({ items, onRemove }: { items: Attachment[]; onRemove: (index: number) => void }): ComponentChild {
  if (!items.length) return null;
  return (
    <div class="composer-attachments">
      {items.map((a, i) =>
        a.kind === "image" && a.url ? (
          <span key={i} class="pending-image">
            <img src={a.url} alt={a.name} />
            <button type="button" class="pending-remove" aria-label={t("Remove", "Убрать")} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} stroke={2.6} />
            </button>
          </span>
        ) : (
          <span key={i} class="pending-file">
            <Icon name="file-text" size={14} />
            <span class="u-truncate">{a.name}</span>
            <span class="u-caption">{bytes(a.size)}</span>
            <button type="button" class="pending-remove" aria-label={t("Remove", "Убрать")} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} stroke={2.6} />
            </button>
          </span>
        ),
      )}
    </div>
  );
}

/* ── composer ── */

interface Mention {
  /** index of the "@" that opened it */
  at: number;
}

interface ComposerProps {
  session: Session;
  running: boolean;
  onSend: (text: string, attachments: Attachment[]) => Promise<boolean>;
  onStop: () => void;
}

export function Composer({ session, running, onSend, onStop }: ComposerProps) {
  const agents = data.agents.value;
  const sendOnEnter = data.settings.value?.sendOnEnter ?? true;
  const [value, setValue] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [mention, setMention] = useState<Mention | null>(null);
  const [highlight, setHighlight] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const room = session.kind === "room";
  const roomAgents = room ? (session.memberIds ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a) : [];
  const query = mention ? value.slice(mention.at + 1, ref.current?.selectionStart ?? value.length) : "";
  const matches = mention ? roomAgents.filter((a) => a.name.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6) : [];
  const target = answeringAgent(session, value, agents);
  const canSend = !!value.trim() || attachments.length > 0;

  const resize = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, MAX_LINES * LINE_H + 20)}px`;
  }, []);

  useEffect(() => {
    resize();
  }, [value, resize]);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [session.id]);

  // suggestions and quick actions drop text into the box
  const draft = ui.draft.value;
  useEffect(() => {
    if (!draft || draft.sessionId !== session.id) return;
    setValue(draft.text);
    ui.draft.value = null;
    ref.current?.focus();
  }, [draft, session.id]);

  const addFiles = (files: File[]): void => {
    if (!files.length || reading || sending) return;
    const remaining = 8 - attachments.length;
    setReading(true);
    void readAttachments(files.slice(0, remaining)).then((res) => {
      setAttachments((current) => [...current, ...res.attachments]);
      const msg = skippedMessage(res.skipped);
      if (msg) toast("info", msg);
      if (files.length > remaining) toast("info", t("Up to 8 files per message.", "До 8 файлов на сообщение."));
    }).finally(() => setReading(false));
  };

  const updateMention = (text: string, caret: number): void => {
    const before = text.slice(0, caret);
    const at = before.lastIndexOf("@");
    const valid = room && at >= 0 && (at === 0 || /\s/.test(before[at - 1]!)) && !/\s/.test(before.slice(at + 1));
    const next = valid && roomAgents.some((a) => a.name.toLowerCase().startsWith(before.slice(at + 1).toLowerCase())) ? { at } : null;
    setMention(next);
    setHighlight(0);
  };

  const pickMention = (agent: Agent): void => {
    if (!mention) return;
    const caret = ref.current?.selectionStart ?? value.length;
    setValue(`${value.slice(0, mention.at)}@${agent.name} ${value.slice(caret)}`);
    setMention(null);
    requestAnimationFrame(() => {
      const pos = mention.at + agent.name.length + 2;
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  const submit = async (): Promise<void> => {
    const text = value.trim();
    if (sending || reading || !ui.connected.value || (!text && !attachments.length)) return;
    setSending(true);
    const ok = await onSend(text, attachments);
    setSending(false);
    if (ok) {
      setValue("");
      setAttachments([]);
      setMention(null);
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (mention && matches.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickMention(matches[highlight]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    const enter = sendOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey;
    if (e.key === "Enter" && enter && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const attachLabel = t("Attach text files", "Прикрепить текстовые файлы");
  const stopLabel = t("Stop", "Остановить");
  const sendLabel = sendOnEnter ? t("Send", "Отправить") : t("Send (⌘Enter)", "Отправить (⌘Enter)");
  const promptLabel = t("Message", "Сообщение");
  const placeholder = room
    ? t("Message the room — @name picks who answers", "Напишите в комнату — @имя выбирает, кто ответит")
    : t(`Message ${target?.name ?? "the agent"}…`, "Напишите сообщение…");

  return (
    <div class="composer-wrap">
      <div class={`composer${dragging ? " is-dragging" : ""}${sending ? " is-sending" : ""}`}>
        <PendingAttachments items={attachments} onRemove={(i) => setAttachments((cur) => cur.filter((_, j) => j !== i))} />
        <textarea
          ref={ref}
          class="composer-input"
          value={value}
          rows={1}
          placeholder={running ? t("Queue a message…", "Сообщение в очередь…") : placeholder}
          aria-label={promptLabel}
          readOnly={sending}
          onInput={(e) => {
            const el = e.currentTarget;
            setValue(el.value);
            updateMention(el.value, el.selectionStart ?? el.value.length);
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            if (files.length && !e.clipboardData?.getData("text/plain")) {
              e.preventDefault();
              addFiles(files);
            }
          }}
          onDragOver={(e) => {
            if (e.dataTransfer?.types.includes("Files")) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            addFiles([...(e.dataTransfer?.files ?? [])]);
          }}
        />
        {dragging ? <div class="composer-drop">{t("Drop files to attach", "Отпустите файлы, чтобы прикрепить")}</div> : null}
        {mention ? (
          <div class="mention-pop" role="listbox">
            {matches.map((a, i) => (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={i === highlight}
                class={`mention-item${i === highlight ? " is-active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(a);
                }}
              >
                <Avatar visual={a.visual} size={20} />
                <span class="u-truncate">{a.name}</span>
                <span class="u-caption u-truncate">{a.role}</span>
              </button>
            ))}
          </div>
        ) : null}
        <input ref={fileRef} type="file" multiple hidden accept={acceptPattern()} onChange={(e) => {
          addFiles([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = "";
        }} />
        <button type="button" class="icon-btn composer-attach" data-tip={attachLabel} aria-label={attachLabel} disabled={reading || sending} onClick={() => fileRef.current?.click()}>
          <Icon name="plus" size={17} stroke={2} />
        </button>
        <div class="composer-bar">
          {room ? <AvatarStack visuals={roomAgents.map((a) => a.visual)} size={18} /> : null}
          <ModelPicker session={session} agents={agents} text={value} />
          {target ? <IconButton icon="sliders-horizontal" size={30} iconSize={16}
            label={t(`Configure ${target.name}`, `Настроить агента «${target.name}»`)}
            onClick={() => (ui.editor.value = { agentId: target.id })} /> : null}
          {running ? <button type="button" class="send-btn is-stop" aria-label={stopLabel} data-tip={stopLabel} onClick={onStop}>
            <Icon name="square" size={12} stroke={2.6} />
          </button> : null}
          {(!running || canSend) ? <button type="button" class={`send-btn${canSend ? " is-ready" : ""}`}
            aria-label={running ? t("Queue message", "Добавить в очередь") : sendLabel} disabled={!canSend || sending || reading || !ui.connected.value} onClick={() => void submit()}>
            <Icon name="arrow-up" size={17} stroke={2.6} />
          </button> : null}
        </div>
      </div>
      {!ui.connected.value ? <div class="composer-note" role="status">{t("Local service disconnected. Reconnecting…", "Связь с локальным сервисом потеряна. Переподключаемся…")}</div> : null}
    </div>
  );
}
