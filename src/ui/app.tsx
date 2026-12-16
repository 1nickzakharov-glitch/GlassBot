import { mac } from "./lib/mac.ts";
import { isPhone } from "./lib/phone.ts";
// Application root: boot states, the first-run wizard, then the shell (rail, sidebar, chat or a page).
import { useEffect } from "preact/hooks";
import type { CSSProperties } from "preact";
import { Icon, Logo } from "./components/Icon.tsx";
import { Button } from "./components/primitives.tsx";
import { Toasts } from "./components/overlay.tsx";
import { boot, data, isDark, saveSettings, setView, ui, VIEWS, type View } from "./state/store.ts";
import { Sidebar } from "./views/Sidebar.tsx";
import { ChatView } from "./chat/Chat.tsx";
import { ShareDialog } from "./views/AgentSharing.tsx";
import { AgentsView } from "./views/Agents.tsx";
import { AgentEditor } from "./views/AgentEditor.tsx";
import { Onboarding } from "./views/Onboarding.tsx";
import { ConnectionsView } from "./views/Connections.tsx";
import { SettingsView } from "./views/Settings.tsx";
import { Workbench } from "./views/Workbench.tsx";
import { RoutinesView } from "./views/Routines.tsx";
import { SkillsView } from "./views/Skills.tsx";
import { t } from "./lib/i18n.ts";

const VIEW_LABEL: Record<View, [string, string]> = {
  chats: ["Chats", "Чаты"],
  agents: ["Agents", "Агенты"],
  activity: ["Activity", "Активность"],
  routines: ["Schedules", "Расписания"],
  skills: ["Skills", "Навыки"],
  connections: ["Connections", "Подключения"],
  settings: ["Settings", "Настройки"],
};

function Rail() {
  const view = ui.view.value;
  const dark = isDark();
  const pending = data.pendingApprovals.value.length;
  const unread = data.sessions.value.reduce((n, s) => n + s.unread, 0);
  const themeLabel = dark ? t("Switch to light theme", "Светлая тема") : t("Switch to dark theme", "Тёмная тема");
  const settingsLabel = t(...VIEW_LABEL.settings);
  return (
    <nav class="rail" aria-label={t("Sections", "Разделы")}>
      <button type="button" class="rail-logo" aria-label="GlassBot" onClick={() => setView("chats")}>
        <Logo size={30} />
      </button>
      <div class="rail-group">
        {VIEWS.map((v) => {
          const on = view === v.id;
          const label = t(...VIEW_LABEL[v.id]);
          const attention = v.id === "activity" && pending > 0;
          return (
            <button key={v.id} type="button" class={`rail-btn tip${on ? " is-active" : ""}`} aria-label={attention ? `${label} · ${pending}` : label} aria-current={on ? "page" : undefined} data-tip={label} data-tip-pos="right" onClick={() => {if(v.id==="chats" && matchMedia("(max-width:720px)").matches){const open=!ui.sidebarOpen.value;setView("chats");ui.sidebarOpen.value=open;}else setView(v.id)}}>
              <Icon name={v.icon} size={19} />
              {attention ? <span class="badge rail-count" aria-hidden="true">{pending > 99 ? "99+" : pending}</span> : null}
              {v.id === "chats" && unread > 0 && !on ? <span class="rail-dot" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      <div class="rail-group rail-bottom">
        <button type="button" class="rail-btn tip" aria-label={themeLabel} data-tip={themeLabel} data-tip-pos="right" onClick={() => void saveSettings({ theme: dark ? "light" : "dark" })}>
          <Icon name={dark ? "sun" : "moon"} size={18} />
        </button>
        <button type="button" class={`rail-btn tip${view === "settings" ? " is-active" : ""}`} aria-label={settingsLabel} aria-current={view === "settings" ? "page" : undefined} data-tip={settingsLabel} data-tip-pos="right" onClick={() => setView("settings")}>
          <Icon name="settings" size={18} />
        </button>
      </div>
    </nav>
  );
}

function Shell() {
  const view = ui.view.value;
  const drawer = ui.sidebarOpen.value;
  const dark = isDark();
  const pending = data.pendingApprovals.value.length;
  const unread = data.sessions.value.reduce((n, s) => n + s.unread, 0);
  useEffect(() => {
    mac?.postMessage({ view, dark, pending, unread });
  }, [view, dark, pending, unread]);
  const chats = view === "chats";
  return (
    <div class={`app${isPhone ? " phone-page" : ""}${drawer ? " is-sidebar-open" : ""}`}>
      {!isPhone && !mac && <Rail />}
      {drawer ? (
        <button type="button" class="sidebar-scrim" aria-label={t("Close sidebar", "Закрыть список чатов")} onClick={() => (ui.sidebarOpen.value = false)} />
      ) : null}
      {chats ? <Sidebar /> : null}
      <main class="main">{chats ? <ChatView /> : view === "agents" ? <AgentsView /> : view === "connections" ? <ConnectionsView /> : view === "settings" ? <SettingsView /> : view === "activity" ? <Workbench /> : view === "routines" ? <RoutinesView /> : <SkillsView />}</main>
      <AgentEditor />
      {ui.shareAgentId.value ? <ShareDialog key={ui.shareAgentId.value} agentId={ui.shareAgentId.value} onClose={() => (ui.shareAgentId.value = null)} /> : null}
      <Toasts />
    </div>
  );
}

function Boot() {
  return (
    <div class="app">
      <div class="boot">
        <span class="boot-logo">
          <Logo size={52} />
        </span>
        <div class="boot-title">{t("Starting GlassBot", "Запускаем GlassBot")}</div>
      </div>
    </div>
  );
}

function BootError() {
  const message = ui.bootError.value ?? "";
  const detail = message === "Failed to fetch" || message.includes("fetch") ? t("The local service is not answering. Start it again with “glasshouse” in the terminal.", "Локальный сервис не отвечает. Запустите его снова командой «glasshouse» в терминале.") : "";
  return (
    <div class="app">
      <div class="boot">
        <Logo size={52} />
        <div class="boot-title">{t("GlassBot could not load", "Не удалось загрузить GlassBot")}</div>
        <div class="boot-text">{detail || t("Something went wrong while talking to the local service.", "Что-то пошло не так при обращении к локальному сервису.")}</div>
        <div class="boot-code" style={{ display: message ? undefined : "none" } as CSSProperties}>
          {message}
        </div>
        <div class="boot-actions">
          <Button variant="primary" icon="rotate-cw" onClick={() => location.reload()}>
            {t("Try again", "Попробовать снова")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function App() {
  useEffect(() => {
    void boot();
  }, []);
  if (!ui.booted.value) return <Boot />;
  if (ui.bootError.value) return <BootError />;
  if (!data.onboarded.value) return <Onboarding />;
  return <Shell />;
}
