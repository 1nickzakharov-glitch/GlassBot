// The contact list: every agent is a contact with its inbox on top and named chats nested; rooms come last.
import { useEffect, useState } from "preact/hooks";
import type { VNode } from "preact";
import type { Agent, Session } from "../../shared/types.ts";
import { Avatar, AvatarStack } from "../components/Avatar.tsx";
import { Icon } from "../components/Icon.tsx";
import { Button, IconButton } from "../components/primitives.tsx";
import { Dialog, Menu, type MenuItem } from "../components/overlay.tsx";
import { agentById, chatsOf, connectedCount, data, newChat, newRoom, openAgent, openSession, rooms, runSearch, setView, titleOf, togglePin, ui } from "../state/store.ts";
import { shortWhen } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";

interface Group {
  agent: Agent;
  inbox?: Session;
  chats: Session[];
  at: number;
  unread: number;
}

function groupSessions(): Group[] {
  return data.agents.value.map((agent) => {
    const mine = chatsOf(agent.id);
    const chats = mine.filter((s) => !!s.title).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    return {
      agent,
      inbox: mine.find((s) => !s.title),
      chats,
      at: mine.reduce((max, s) => Math.max(max, s.updatedAt), agent.createdAt),
      unread: mine.reduce((n, s) => n + s.unread, 0),
    };
  });
}

function highlight(snippet: string, q: string): VNode[] {
  const i = q ? snippet.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return [<span>{snippet}</span>];
  return [<span>{snippet.slice(0, i)}</span>, <mark>{snippet.slice(i, i + q.length)}</mark>, ...highlight(snippet.slice(i + q.length), q)];
}

/* ── rows ── */

function Unread({ n }: { n: number }) {
  return n > 0 ? <span class="badge">{n > 99 ? "99+" : n}</span> : null;
}

function AgentRow({ group }: { group: Group }) {
  const { agent, inbox, unread } = group;
  const active = !!inbox && ui.activeId.value === inbox.id;
  const live = !!inbox && data.typing.value[inbox.id] === agent.id;
  const open = (): void => {
    if (inbox) void openSession(inbox.id);
    else void openAgent(agent.id);
  };
  const newLabel = t("New chat with this agent", "Новый чат с агентом");
  const settingsLabel = t("Agent settings", "Настройки агента");
  return (
    <div class={`contact${active ? " is-active" : ""}${unread ? " has-unread" : ""}`}>
      <button type="button" class="contact-main" onClick={open} aria-current={active ? "page" : undefined}>
        <span class="contact-avatar">
          <Avatar visual={agent.visual} size={28} live={live} />
        </span>
        <span class="contact-text">
          <span class="contact-row">
            <span class="contact-name u-truncate">{agent.name}</span>
            <span class="contact-when">{group.at ? shortWhen(group.at) : ""}</span>
          </span>
          <span class="contact-row">
            <span class={`contact-preview u-truncate${unread ? " is-unread" : ""}`}>{inbox?.preview || agent.role}</span>
            <span class="contact-badge">
              <Unread n={unread} />
            </span>
          </span>
        </span>
      </button>
      <span class="contact-hover">
        <IconButton icon="square-pen" size={26} iconSize={14} label={newLabel} tipPos="bottom" onClick={() => void newChat(agent.id)} />
        <IconButton icon="sliders-horizontal" size={26} iconSize={14} label={settingsLabel} tipPos="bottom" onClick={() => (ui.editor.value = { agentId: agent.id })} />
      </span>
    </div>
  );
}

function sessionMenu(s: Session): MenuItem[] {
  return [
    { icon: s.pinned ? "pin-off" : "pin", label: s.pinned ? t("Unpin", "Открепить") : t("Pin", "Закрепить"), onSelect: () => void togglePin(s.id) },
    { icon: "pencil", label: t("Rename", "Переименовать"), onSelect: () => (ui.renaming.value = s.id) },
    "sep",
    { icon: "trash-2", label: t("Delete chat", "Удалить чат"), danger: true, onSelect: () => (ui.confirmDelete.value = s.id) },
  ];
}

function ChatRow({ session: s, agent }: { session: Session; agent?: Agent }) {
  const active = ui.activeId.value === s.id;
  const live = data.typing.value[s.id] !== undefined;
  return (
    <div class={`chatrow${active ? " is-active" : ""}${s.unread ? " has-unread" : ""}`}>
      <button type="button" class="chatrow-main" onClick={() => void openSession(s.id)} aria-current={active ? "page" : undefined}>
        {s.pinned ? <Icon name="pin" size={12} class="chatrow-pin" /> : null}
        <span class={`chatrow-title u-truncate${s.unread ? " is-unread" : ""}`}>{s.title}</span>
        {live ? <span class="chatrow-live" aria-label={t("typing", "печатает")} /> : null}
        <span class="contact-when">{shortWhen(s.updatedAt)}</span>
        <Unread n={s.unread} />
      </button>
      <span class="chatrow-menu">
        <Menu items={sessionMenu(s)} trigger={({ toggle }) => <IconButton icon="ellipsis" size={24} iconSize={15} label={t("Chat options", "Параметры чата")} onClick={toggle} />} />
      </span>
      {agent ? <span class="sr-only">{agent.name}</span> : null}
    </div>
  );
}

function RoomRow({ session: s }: { session: Session }) {
  const active = ui.activeId.value === s.id;
  const members = (s.memberIds ?? []).map((id) => agentById(id)).filter((a): a is Agent => !!a);
  return (
    <div class={`contact contact-room${active ? " is-active" : ""}${s.unread ? " has-unread" : ""}`}>
      <button type="button" class="contact-main" onClick={() => void openSession(s.id)} aria-current={active ? "page" : undefined}>
        <span class="contact-avatar">
          <AvatarStack visuals={members.map((m) => m.visual)} size={28} />
        </span>
        <span class="contact-text">
          <span class="contact-row">
            <span class="contact-name u-truncate">{titleOf(s)}</span>
            <span class="contact-when">{shortWhen(s.updatedAt)}</span>
          </span>
          <span class="contact-row">
            <span class={`contact-preview u-truncate${s.unread ? " is-unread" : ""}`}>{s.preview || t(`${members.length} agents in the room`, `Агентов в комнате: ${members.length}`)}</span>
            <span class="contact-badge">
              <Unread n={s.unread} />
            </span>
          </span>
        </span>
      </button>
      <span class="contact-hover">
        <Menu items={sessionMenu(s)} trigger={({ toggle }) => <IconButton icon="ellipsis" size={26} iconSize={15} label={t("Room options", "Параметры комнаты")} onClick={toggle} />} />
      </span>
    </div>
  );
}

/* ── search ── */

function SearchResults() {
  const hits = ui.hits.value ?? [];
  const q = ui.search.value.trim();
  if (!hits.length && !ui.searching.value) {
    return <div class="sidebar-empty">{t(`Nothing found for “${q}”`, `Ничего не найдено по запросу «${q}»`)}</div>;
  }
  return (
    <div class="results">
      {hits.map((hit) => {
        const session = data.sessions.value.find((s) => s.id === hit.sessionId);
        const agent = session ? agentById(session.agentId) : undefined;
        return (
          <button
            key={`${hit.sessionId}:${hit.messageId}`}
            type="button"
            class="result"
            onClick={() => {
              ui.jumpTo.value = hit.messageId;
              void openSession(hit.sessionId);
            }}
          >
            {agent ? <Avatar visual={agent.visual} size={20} /> : null}
            <span class="result-text">
              <span class="result-title u-truncate">{session ? titleOf(session) : ""}</span>
              <span class="result-snippet">{highlight(hit.snippet, q)}</span>
            </span>
            <span class="contact-when">{shortWhen(hit.createdAt)}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ── new room ── */

function NewRoomDialog() {
  const agents = data.agents.value;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const close = (): void => {
    ui.newRoom.value = false;
  };
  const flip = (id: string): void => {
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <Dialog
      onClose={close}
      title={t("New room", "Новая комната")}
      subtitle={t("Agents answer when you @mention them", "Агенты отвечают, когда вы упоминаете их через @")}
      width={420}
      footer={
        <>
          <Button onClick={close}>{t("Cancel", "Отмена")}</Button>
          <Button variant="primary" disabled={picked.size < 2} onClick={() => void newRoom([...picked]).then(close)}>
            {t("Create room", "Создать комнату")}
          </Button>
        </>
      }
    >
      <div class="pick-list">
        {agents.map((a) => {
          const on = picked.has(a.id);
          return (
            <button key={a.id} type="button" class={`pick${on ? " is-on" : ""}`} role="option" aria-selected={on} onClick={() => flip(a.id)}>
              <Avatar visual={a.visual} size={26} />
              <span class="pick-text">
                <span class="u-truncate">{a.name}</span>
                <span class="u-caption u-truncate">{a.role}</span>
              </span>
              <span class={`check${on ? " is-on" : ""}`}>{on ? <Icon name="check" size={12} stroke={2.8} /> : null}</span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}

/* ── sidebar ── */

export function Sidebar() {
  const [text, setText] = useState(() => ui.search.value);
  const searching = ui.searching.value;
  const searchingResults = ui.hits.value !== null;
  const roomList = rooms.value;
  const connected = connectedCount.value;
  const online = ui.connected.value;

  // debounce keystrokes before asking the daemon
  useEffect(() => {
    const id = setTimeout(() => {
      if (text !== ui.search.value) void runSearch(text);
    }, 200);
    return () => clearTimeout(id);
  }, [text]);

  const searchLabel = t("Search chats", "Поиск по чатам");
  const newChatLabel = t("New chat", "Новый чат");
  const newRoomLabel = t("New room", "Новая комната");

  return (
    <aside class="sidebar">
      <div class="sidebar-head">
        <h1 class="sidebar-title">{t("Chats", "Чаты")}</h1>
        {searching ? <span class="spinner search-spinner" aria-hidden="true" /> : null}
        <span class="u-grow" />
        <IconButton icon="users" size={30} iconSize={16} label={newRoomLabel} tipPos="bottom" onClick={() => (ui.newRoom.value = true)} />
        <IconButton icon="square-pen" size={30} iconSize={16} label={newChatLabel} tipPos="bottom" onClick={() => void newChat()} />
      </div>
      <div class={`sidebar-search${text ? " has-text" : ""}`}>
        <Icon name="search" size={14} />
        <input
          type="text"
          value={text}
          placeholder={searchLabel}
          aria-label={searchLabel}
          onInput={(e) => {
            setText(e.currentTarget.value);
            if (!e.currentTarget.value) void runSearch("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setText("");
              void runSearch("");
            }
          }}
        />
        {text ? (
          <button
            type="button"
            class="search-clear"
            aria-label={t("Clear search", "Очистить поиск")}
            onClick={() => {
              setText("");
              void runSearch("");
            }}
          >
            <Icon name="x" size={12} stroke={2.6} />
          </button>
        ) : null}
      </div>
      <div class="sidebar-scroll">{searchingResults ? <SearchResults /> : <ContactList roomList={roomList} />}</div>
      <footer class="sidebar-foot">
        <button type="button" class="foot-status" onClick={() => setView("connections")}>
          <span class={`conn-dot${!online ? " is-off" : connected ? " is-ok" : " is-warn"}`} />
          <span class="u-truncate">
            {!online
              ? t("Reconnecting…", "Переподключение…")
              : connected
                ? t(`${connected} connection${connected === 1 ? "" : "s"}`, `${connected} ${connected === 1 ? "подключение" : connected < 5 ? "подключения" : "подключений"}`)
                : t("No model connected", "Модель не подключена")}
          </span>
          <Icon name="chevron-right" size={13} />
        </button>
      </footer>
      {ui.newRoom.value ? <NewRoomDialog /> : null}
    </aside>
  );
}

function ContactList({ roomList }: { roomList: Session[] }) {
  const groups = groupSessions();
  return (
    <>
      <nav class="contacts" aria-label={t("Agents", "Агенты")}>
        {groups.map((g) => (
          <div key={g.agent.id} class="contact-group">
            <AgentRow group={g} />
            {g.chats.map((s) => (
              <ChatRow key={s.id} session={s} agent={g.agent} />
            ))}
          </div>
        ))}
      </nav>
      {roomList.length ? (
        <>
          <div class="sidebar-section">{t("Rooms", "Комнаты")}</div>
          <nav class="contacts" aria-label={t("Rooms", "Комнаты")}>
            {roomList.map((s) => (
              <RoomRow key={s.id} session={s} />
            ))}
          </nav>
        </>
      ) : null}
    </>
  );
}
