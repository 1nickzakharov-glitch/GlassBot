// Settings: appearance, chat behaviour, language and data — one section at a time behind a side list.
import { useState } from "preact/hooks";
import type { CSSProperties, VNode } from "preact";
import type { Settings, Theme } from "../../shared/types.ts";
import { inkOn } from "../../shared/avatar.ts";
import { Icon, Logo } from "../components/Icon.tsx";
import { Button, IconButton, Segmented, Toggle, type SegmentOption } from "../components/primitives.tsx";
import { Page, Row } from "./Page.tsx";
import { data, isDark, saveSettings, setView } from "../state/store.ts";
import { copyText } from "../lib/clipboard.ts";
import { money, tokens } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";

type SectionId = "appearance" | "chat" | "language" | "data" | "about";

const DEFAULT_BUBBLE = "#11110f";
const BUBBLES = ["#11110f", "#2f9fe6", "#3c81f6", "#895cf5", "#e2537a", "#e4573f", "#f0a13a", "#43b56d", "#2fb3c4"];

/** The same color math the app applies to real bubbles, so the preview never lies. */
function bubbleStyle(color: string): CSSProperties {
  const dark = isDark();
  const custom = color !== DEFAULT_BUBBLE;
  const bg = custom ? color : dark ? "#f2f2f0" : DEFAULT_BUBBLE;
  const ink = custom ? inkOn(color) : dark ? "#0a0a0a" : "#ffffff";
  return { background: bg, color: ink };
}

/* ── appearance ── */

function Appearance() {
  const s = data.settings.value!;
  const [radius, setRadius] = useState(s.bubbleRadius);
  const themeOptions: SegmentOption<Theme>[] = [
    { value: "light", label: t("Light", "Светлая"), icon: "sun" },
    { value: "dark", label: t("Dark", "Тёмная"), icon: "moon" },
    { value: "system", label: t("System", "Системная"), icon: "monitor" },
  ];
  const sizeLabel = t("Chat text size", "Размер текста в чате");
  const monoLabel = t("Monospace in code blocks", "Моноширинный шрифт в коде");
  const motionLabel = t("Avatar motion", "Живые аватары");
  const textureLabel = t("Avatar texture", "Текстура аватаров");
  return (
    <div class="rows">
      <Row title={t("Theme", "Тема")} text={t("System follows the appearance of your computer.", "«Системная» повторяет оформление компьютера.")}>
        <Segmented<Theme> value={s.theme} options={themeOptions} onChange={(theme) => void saveSettings({ theme })} label={t("Theme", "Тема")} />
      </Row>
      <Row title={sizeLabel} text={t("Applies to messages and answers.", "Действует на сообщения и ответы.")}>
        <Segmented<Settings["fontSize"]> value={s.fontSize} options={[{ value: "S", label: t("Small", "Мелкий") }, { value: "M", label: t("Medium", "Средний") }, { value: "L", label: t("Large", "Крупный") }]} onChange={(fontSize) => void saveSettings({ fontSize })} label={sizeLabel} />
      </Row>
      <Row title={t("Your message bubbles", "Ваши сообщения")} text={t("Color and shape of your own bubbles.", "Цвет и форма ваших сообщений в чате.")} stacked>
        <div class="bubble-picker">
          <span class="bubble-preview" style={{ ...bubbleStyle(s.userBubbleColor), borderRadius: `${radius}px` }}>
            {t("Looks like this", "Вот так")}
          </span>
          <div class="u-grow">
            <div class="swatch-row" role="radiogroup" aria-label={t("Bubble color", "Цвет сообщений")}>
              {BUBBLES.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={s.userBubbleColor === c} aria-label={c} class={`swatch${s.userBubbleColor === c ? " is-on" : ""}`} style={{ background: c }} onClick={() => void saveSettings({ userBubbleColor: c })} />
              ))}
            </div>
            <label class="range">
              <span>{t("Corners", "Углы")}</span>
              <input type="range" min={6} max={28} step={1} value={radius} aria-label={t("Bubble corners", "Углы сообщений")} onInput={(e) => setRadius(Number(e.currentTarget.value))} onChange={() => void saveSettings({ bubbleRadius: radius })} />
            </label>
          </div>
        </div>
      </Row>
      <Row title={monoLabel} text={t("Off by default: code keeps the system font. This is the only place a monospace font is ever used.", "По умолчанию выключено: код набран тем же шрифтом. Единственное место, где может быть моноширинный шрифт.")}>
        <Toggle checked={s.codeFontMono} label={monoLabel} onChange={(v) => void saveSettings({ codeFontMono: v })} />
      </Row>
      <Row title={motionLabel} text={t("Agents blink and look around while they work.", "Агенты моргают и оглядываются, пока работают.")}>
        <Toggle checked={s.avatarMotion} label={motionLabel} onChange={(v) => void saveSettings({ avatarMotion: v })} />
      </Row>
      <Row title={textureLabel} text={t("The faint pattern of code inside each agent.", "Едва заметный узор из кода внутри каждого агента.")}>
        <Toggle checked={s.avatarTexture} label={textureLabel} onChange={(v) => void saveSettings({ avatarTexture: v })} />
      </Row>
    </div>
  );
}

/* ── chat ── */

function ChatSettings() {
  const s = data.settings.value!;
  const agents = data.agents.value;
  const followers = agents.filter((a) => !a.providerId);
  const enterLabel = t("Send with Enter", "Отправлять по Enter");
  return (
    <div class="rows">
      <Row title={enterLabel} text={s.sendOnEnter ? t("Shift+Enter adds a new line.", "Shift+Enter переносит строку.") : t("Enter adds a new line; Ctrl/⌘+Enter sends.", "Enter переносит строку; отправка — Ctrl/⌘+Enter.")}>
        <Toggle checked={s.sendOnEnter} label={enterLabel} onChange={(v) => void saveSettings({ sendOnEnter: v })} />
      </Row>
      <Row title={t("Default model", "Модель по умолчанию")} text={t(`${followers.length} of ${agents.length} agents answer through it.`, `Через неё отвечают агентов: ${followers.length} из ${agents.length}.`)}>
        <Button size="sm" icon="plug" onClick={() => setView("connections")}>
          {t("Connections", "Подключения")}
        </Button>
      </Row>
    </div>
  );
}

/* ── language ── */

function Language() {
  const s = data.settings.value!;
  const label = t("Interface language", "Язык интерфейса");
  return (
    <div class="rows">
      <Row title={label} text={t("Automatic follows the browser language. Agents always answer in the language you write in.", "«Авто» повторяет язык браузера. Агенты всегда отвечают на языке, на котором вы пишете.")}>
        <Segmented<Settings["language"]> value={s.language} options={[{ value: "auto", label: t("Auto", "Авто") }, { value: "ru", label: "Русский" }, { value: "en", label: "English" }]} onChange={(language) => void saveSettings({ language })} label={label} />
      </Row>
    </div>
  );
}

/* ── data ── */

function DataSection() {
  const usage = data.usage.value;
  const dir = data.app.value.dataDir;
  return (
    <div class="rows">
      <Row title={t("Data folder", "Папка данных")} text={t("Chats, agents, skills and settings live here. API keys are kept in the system keychain and are never written to disk as plain text.", "Здесь хранятся чаты, агенты, навыки и настройки. API-ключи лежат в Связке ключей и никогда не записываются на диск открытым текстом.")} stacked>
        <div class="row-aside">
          <span class="path u-truncate">{dir}</span>
          <IconButton icon="copy" size={30} iconSize={15} label={t("Copy path", "Копировать путь")} onClick={() => void copyText(dir)} />
        </div>
      </Row>
      <Row title={t("Usage", "Использование")} text={t("Pay-per-token models only; subscriptions are not counted.", "Только модели с оплатой за токены; подписки не учитываются.")}>
        <dl class="usage">
          <div>
            <dt>{t("Today", "Сегодня")}</dt>
            <dd>{money(usage.today)}</dd>
          </div>
          <div>
            <dt>{t("This month", "За месяц")}</dt>
            <dd>{money(usage.month)}</dd>
          </div>
          <div>
            <dt>{t("Tokens", "Токены")}</dt>
            <dd>{tokens(usage.inputTokens + usage.outputTokens)}</dd>
          </div>
          <div>
            <dt>{t("Answers", "Ответы")}</dt>
            <dd>{usage.runs.toLocaleString()}</dd>
          </div>
        </dl>
      </Row>
    </div>
  );
}

/* ── about ── */

function About() {
  const app = data.app.value;
  const rows: Array<[string, string]> = [
    [t("Version", "Версия"), app.version],
    [t("Platform", "Платформа"), app.platform === "darwin" ? "macOS" : app.platform],
    [t("Data folder", "Папка данных"), app.dataDir],
  ];
  return (
    <div class="about">
      <Logo size={56} />
      <div class="about-name">GlassBot</div>
      <div class="about-text">
        {t("Agents and chat history are stored on this computer. The selected provider receives the context needed to answer.", "Профили агентов и история хранятся на этом компьютере. Выбранному провайдеру передаётся контекст, необходимый для ответа.")}
      </div>
      <dl class="summary">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ── page ── */

const SECTIONS: Array<{ id: SectionId; icon: string; label: [string, string] }> = [
  { id: "appearance", icon: "palette", label: ["Appearance", "Оформление"] },
  { id: "chat", icon: "message-circle", label: ["Chats", "Чаты"] },
  { id: "language", icon: "languages", label: ["Language", "Язык"] },
  { id: "data", icon: "database", label: ["Data & usage", "Данные и расход"] },
  { id: "about", icon: "info", label: ["About", "О приложении"] },
];

export function SettingsView() {
  const [section, setSection] = useState<SectionId>("appearance");
  const panes: Record<SectionId, VNode> = {
    appearance: <Appearance />,
    chat: <ChatSettings />,
    language: <Language />,
    data: <DataSection />,
    about: <About />,
  };
  return (
    <Page title={t("Settings", "Настройки")} subtitle={t("Changes apply immediately and are saved on their own.", "Изменения применяются сразу и сохраняются сами.")}>
      <div class="settings">
        <nav class="settings-nav" role="tablist" aria-label={t("Settings sections", "Разделы настроек")}>
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" role="tab" aria-selected={section === s.id} class={`settings-nav-btn${section === s.id ? " is-active" : ""}`} onClick={() => setSection(s.id)}>
              <Icon name={s.icon} size={16} />
              {t(...s.label)}
            </button>
          ))}
        </nav>
        <div class="settings-pane" role="tabpanel">
          <div class="section-body" key={section}>
            {panes[section]}
          </div>
        </div>
      </div>
    </Page>
  );
}
