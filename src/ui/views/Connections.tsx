// Connections: the default model, subscriptions, API keys, local models and custom endpoints.
// Keys are typed here once and go straight to the system keychain — the daemon never sends them back.
import { canPair, mac } from "../lib/mac.ts";
import { h } from "preact";
import type { LooseInputHTMLAttributes } from "preact";
import { useState } from "preact/hooks";
import type { Agent, ProviderInfo } from "../../shared/types.ts";
import { Icon } from "../components/Icon.tsx";
import { Button, IconButton, Select, TextField, type SegmentOption } from "../components/primitives.tsx";
import { Page, Section } from "./Page.tsx";
import { data, detectProviders, refreshProvider, removeKey, saveKey, saveProviderConfig, saveSettings, testProvider, toast } from "../state/store.ts";
import { providerCopy, providerName, statusText } from "../lib/providers.ts";
import { t } from "../lib/i18n.ts";

const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;

function secretStoreName(): string {
  return data.app.value.platform === "darwin" ? t("the macOS Keychain", "Связку ключей macOS") : t("the local secret store", "локальное хранилище секретов");
}

const usersOf = (id: string): Agent[] => data.agents.value.filter((a) => a.providerId === id);

/* ── small pieces ── */

function Monogram({ p, size = 36 }: { p: ProviderInfo; size?: number }) {
  const copy = providerCopy(p.id);
  return (
    <span class="monogram" style={{ width: `${size}px`, height: `${size}px`, borderRadius: size > 30 ? "11px" : "9px" }} aria-hidden="true">
      {copy.icon ? <Icon name={copy.icon} size={Math.round(size * 0.5)} /> : copy.monogram}
    </span>
  );
}

function Status({ p }: { p: ProviderInfo }) {
  const { text, tone } = statusText(p);
  return (
    <span class={`status is-${tone}`}>
      <span class={`conn-dot is-${tone}`} />
      {text}
    </span>
  );
}

/** Faces of the agents that use a connection. */
function UsedBy({ agents }: { agents: Agent[] }) {
  if (!agents.length) return null;
  const names = agents.map((u) => u.name).join(", ");
  const count = agents.length;
  const noun = count % 100 >= 11 && count % 100 <= 14 ? "агентов" : count % 10 === 1 ? "агент" : count % 10 >= 2 && count % 10 <= 4 ? "агента" : "агентов";
  const label = t(`${count} ${count === 1 ? "agent" : "agents"}`, `${count} ${noun}`);
  return (
    <span class="used-by" title={names} aria-label={`${label}: ${names}`}>{label}</span>
  );
}

function TestButton({ id, compact }: { id: string; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const label = t("Check", "Проверить");

  const run = async (): Promise<void> => {
    setBusy(true);
    setResult(null);
    const res = await testProvider(id);
    setBusy(false);
    setResult(res ?? { ok: false, message: t("The service did not answer", "Сервис не ответил") });
    if (res?.ok) void refreshProvider(id);
  };

  return (
    <span class="test">
      {compact ? (
        <IconButton icon="circle-dashed" size={28} iconSize={15} label={label} loading={busy} onClick={() => void run()} />
      ) : (
        <Button size="sm" icon="circle-dashed" loading={busy} onClick={() => void run()}>
          {label}
        </Button>
      )}
      {result ? <span class={`test-result is-${result.ok ? "ok" : "bad"}`}>{result.message}</span> : null}
    </span>
  );
}

/** One password field for a key, with Save / Cancel. */
function KeyEntry({ id, onCancel, onSaved }: { id: string; onCancel: () => void; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    const value = key.trim();
    if (!value) return;
    setBusy(true);
    const ok = await saveKey(id, value);
    setBusy(false);
    if (!ok) return;
    toast("success", t(`Key saved in ${secretStoreName()}`, `Ключ сохранён в ${secretStoreName()}`));
    onSaved();
  };

  return (
    <div class="key-form">
      <span class="key-input">
        {h("input", {
          // built through h(): the JSX typings of <input> discriminate on a literal `type`
          type: show ? "text" : "password",
          value: key,
          autocomplete: "off",
          spellcheck: false,
          placeholder: t("Paste the API key", "Вставьте API-ключ"),
          "aria-label": t("API key", "API-ключ"),
          autofocus: true,
          onInput: (e: Event) => setKey((e.currentTarget as HTMLInputElement).value),
          onKeyDown: (e: KeyboardEvent) => void (e.key === "Enter" && save()),
        } as LooseInputHTMLAttributes)}
        <IconButton icon={show ? "eye-off" : "eye"} size={26} iconSize={15} label={show ? t("Hide", "Скрыть") : t("Show", "Показать")} onClick={() => setShow(!show)} />
      </span>
      <Button size="sm" variant="primary" loading={busy} disabled={!key.trim()} onClick={() => void save()}>
        {t("Save", "Сохранить")}
      </Button>
      <IconButton icon="x" size={28} iconSize={15} label={t("Cancel", "Отмена")} onClick={onCancel} />
    </div>
  );
}

/* ── default model ── */

function DefaultModel() {
  const providers = data.providers.value.filter((p) => p.kind !== "mock");
  const settings = data.settings.value;
  const current = providers.find((p) => p.id === settings?.defaultProviderId);
  const followers = data.agents.value.filter((a) => !a.providerId);
  const providerOptions: SegmentOption[] = [
    { value: "", label: t("First working connection", "Первое рабочее подключение") },
    ...providers.map((p) => ({ value: p.id, label: `${providerName(p)}${p.status === "ok" ? "" : ` · ${statusText(p).text}`}`, disabled: p.status !== "ok" })),
  ];
  const models = current?.models ?? [];
  const modelOptions: SegmentOption[] = [{ value: "", label: t("Provider default", "По умолчанию у провайдера") }, ...models.slice(0, 300).map((m) => ({ value: m.id, label: m.label || m.id }))];
  return (
    <Section title={t("Default model", "Модель по умолчанию")} aside={<UsedBy agents={followers} />}>
      <div class="default-model">
        <p class="row-sub">{t("Agents without their own choice answer through it. Any agent can override it in its settings.", "Агенты без своего выбора отвечают через неё. Любой агент может заменить её в своих настройках.")}</p>
        <div class="default-model-fields">
          <label class="connection-field">
            <span class="editor-label">{t("Connection", "Подключение")}</span>
            <Select label={t("Connection", "Подключение")} value={settings?.defaultProviderId ?? ""} options={providerOptions} onChange={(id) => void saveSettings(id ? { defaultProviderId: id, defaultModel: "" } : { defaultProviderId: "" })} />
          </label>
          <label class="connection-field">
            <span class="editor-label">{t("Model", "Модель")}</span>
            {models.length ? (
              <Select label={t("Model", "Модель")} value={settings?.defaultModel ?? ""} options={modelOptions} onChange={(model) => void saveSettings({ defaultModel: model })} />
            ) : (
              <TextField value={settings?.defaultModel ?? ""} placeholder={t("Model id, for example claude-sonnet-4-5", "Id модели, например claude-sonnet-4-5")} onInput={(model) => void saveSettings({ defaultModel: model })} />
            )}
          </label>
        </div>
      </div>
    </Section>
  );
}

/* ── subscriptions ── */

export function Quota({ p }: { p: ProviderInfo }) {
  if (!p.quota?.length) return null;
  return (
    <div class="quota">
      {p.quota.map((w) => (
        <div key={w.label} class="quota-row">
          <span class="quota-label">{w.label}</span>
          <span class="quota-bar">
            <span style={{ width: `${Math.min(100, Math.max(0, w.usedPercent))}%` }} />
          </span>
          <span class="quota-value">{Math.round(w.usedPercent)}%</span>
          {w.resetsAt && Number.isFinite(Date.parse(w.resetsAt)) ? <small class="quota-reset">{t("Resets", "Сброс")} · {new Date(w.resetsAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small> : null}
        </div>
      ))}
    </div>
  );
}

function SubscriptionRow({ p }: { p: ProviderInfo }) {
  const copy = providerCopy(p.id);
  const [busy, setBusy] = useState(false);
  return (
    <div class="prov">
      <div class="prov-main">
        <Monogram p={p} size={40} />
        <div class="prov-text">
          <div class="prov-name">{providerName(p)}</div>
          <div class="row-sub">{t(...copy.about)}</div>
        </div>
        <UsedBy agents={usersOf(p.id)} />
        <Status p={p} />
        <IconButton
          icon="refresh-cw"
          size={30}
          iconSize={15}
          label={t("Check again", "Проверить ещё раз")}
          loading={busy}
          onClick={() => {
            setBusy(true);
            void refreshProvider(p.id).finally(() => setBusy(false));
          }}
        />
      </div>
      <div class="prov-note">{t(...(copy.note ?? copy.about))}</div>
      {p.status === "ok" ? <Quota p={p} /> : null}
    </div>
  );
}

/* ── API keys ── */

function KeyTile({ p }: { p: ProviderInfo }) {
  const copy = providerCopy(p.id);
  const [editing, setEditing] = useState(false);
  const hasKey = !!p.hasKey;
  return (
    <div class={`tile${hasKey ? " is-on" : ""}`}>
      <div class="tile-head">
        <Monogram p={p} />
        <div class="tile-text">
          <div class="tile-name u-truncate">{providerName(p)}</div>
          <div class="tile-vendor u-truncate">{t(...copy.vendor)}</div>
        </div>
        <Status p={p} />
      </div>
      <div class="tile-about">{t(...copy.about)}</div>
      {editing ? (
        <KeyEntry id={p.id} onCancel={() => setEditing(false)} onSaved={() => setEditing(false)} />
      ) : (
        <div class="tile-foot">
          <UsedBy agents={usersOf(p.id)} />
          <span class="u-caption u-truncate">{p.status === "unchecked" ? t("Check saved keys", "Проверка ключа") : hasKey ? t("Saved in the Keychain", "В Связке ключей") : t("No key yet", "Ключа нет")}</span>
          <span class="u-grow" />
          {p.status === "unchecked" ? (
            <Button size="sm" onClick={() => void refreshProvider(p.id)}>{t("Set up", "Настроить")}</Button>
          ) : hasKey ? (
            <>
              <TestButton id={p.id} compact />
              <Button size="sm" onClick={() => setEditing(true)}>
                {t("Replace", "Заменить")}
              </Button>
              <IconButton
                icon="trash-2"
                size={28}
                iconSize={15}
                label={t("Remove key", "Удалить ключ")}
                onClick={() => void removeKey(p.id).then(() => toast("info", t("Key removed", "Ключ удалён")))}
              />
            </>
          ) : (
            <>
              {copy.keyUrl ? (
                <a class="btn btn-ghost btn-sm" {...EXTERNAL} href={copy.keyUrl}>
                  {t("Get a key", "Получить ключ")}
                  <Icon name="external-link" size={13} />
                </a>
              ) : null}
              <Button size="sm" icon="key-round" onClick={() => setEditing(true)}>
                {t("Add key", "Добавить")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ── local models ── */

function LocalRow({ p }: { p: ProviderInfo }) {
  const [url, setUrl] = useState(p.baseUrl ?? "");
  return (
    <div class="prov">
      <div class="prov-main">
        <Monogram p={p} size={40} />
        <div class="prov-text">
          <div class="prov-name">{providerName(p)}</div>
          <div class="row-sub">{t(...providerCopy(p.id).about)}</div>
        </div>
        <UsedBy agents={usersOf(p.id)} />
        <Status p={p} />
        <TestButton id={p.id} />
      </div>
      <div class="prov-inline">
        <input class="field-input field-input-sm" type="text" value={url} placeholder="http://127.0.0.1:11434/v1" aria-label={t("Server address", "Адрес сервера")} onInput={(e) => setUrl(e.currentTarget.value)} />
        <Button size="sm" disabled={!url.trim() || url === p.baseUrl} onClick={() => void saveProviderConfig(p.id, { baseUrl: url.trim() })}>
          {t("Save address", "Сохранить адрес")}
        </Button>
      </div>
    </div>
  );
}

/* ── custom endpoint ── */

function CustomForm({ p }: { p: ProviderInfo }) {
  const [label, setLabel] = useState(p.label ?? "");
  const [url, setUrl] = useState(p.baseUrl ?? "");
  const [model, setModel] = useState(p.defaultModel ?? "");
  const [editingKey, setEditingKey] = useState(false);
  const configured = !!p.baseUrl;
  const valid = /^https?:\/\//i.test(url.trim());
  return (
    <div class="custom-form">
      <div class="custom-grid">
        <label class="editor-field">
          <span class="editor-label">{t("Name", "Название")}</span>
          <TextField value={label} placeholder={t("For example: Company gateway", "Например: шлюз компании")} onInput={setLabel} />
        </label>
        <label class="editor-field">
          <span class="editor-label">{t("API address", "Адрес API")}</span>
          <TextField value={url} placeholder="https://api.example.com/v1" onInput={setUrl} />
        </label>
        <label class="editor-field">
          <span class="editor-label">{t("Model", "Модель")}</span>
          <TextField value={model} placeholder={t("Model id at this provider", "Id модели у этого провайдера")} onInput={setModel} />
        </label>
      </div>
      <div class="custom-actions">
        <Button variant="primary" disabled={!valid} onClick={() => void saveProviderConfig(p.id, { baseUrl: url.trim(), label: label.trim(), model: model.trim() }).then((ok) => ok && toast("success", t("Saved", "Сохранено")))}>
          {t("Save", "Сохранить")}
        </Button>
        {configured ? <TestButton id={p.id} /> : null}
        {configured ? (
          p.hasKey ? (
            <>
              <span class="u-caption">{t("Key saved", "Ключ сохранён")}</span>
              <Button size="sm" onClick={() => setEditingKey(true)}>
                {t("Replace key", "Заменить ключ")}
              </Button>
              <IconButton icon="trash-2" size={28} iconSize={15} label={t("Remove key", "Удалить ключ")} onClick={() => void removeKey(p.id)} />
            </>
          ) : (
            <Button size="sm" icon="key-round" onClick={() => setEditingKey(true)}>
              {t("Add key", "Добавить ключ")}
            </Button>
          )
        ) : null}
      </div>
      {editingKey ? <KeyEntry id={p.id} onCancel={() => setEditingKey(false)} onSaved={() => setEditingKey(false)} /> : null}
      <p class="row-sub">{t("Any OpenAI-compatible API. The key is optional and stays on this computer.", "Любой API, совместимый с OpenAI. Ключ необязателен и остаётся на этом компьютере.")}</p>
    </div>
  );
}

/* ── page ── */

export function ConnectionsView() {
  const providers = data.providers.value.filter((p) => p.kind !== "mock");
  const subscriptions = providers.filter((p) => p.kind === "subscription");
  const keyed = providers.filter((p) => p.kind === "api" && p.id !== "custom");
  const local = providers.filter((p) => p.kind === "local");
  const custom = providers.find((p) => p.id === "custom");
  const [busy, setBusy] = useState(false);
  const working = providers.filter((p) => p.status === "ok").length;

  return (
    <Page
      title={t("Connections", "Подключения")}
      subtitle={
        working
          ? t(`${working} working — agents answer through them`, `Работает: ${working} — через них отвечают агенты`)
          : t("Connect a subscription, an API key or a local model", "Подключите подписку, API-ключ или локальную модель")
      }
      actions={
        <Button
          icon="refresh-cw"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void detectProviders().finally(() => setBusy(false));
          }}
        >
          {t("Scan this computer", "Найти на этом компьютере")}
        </Button>
      }
    >
      <div class="connections-view">
      {canPair ? <Section title={t("Devices", "Устройства")}>
        <div class="device-link">
          <div>
            <strong>iPhone и Apple Watch</strong>
            <p class="row-sub">{t("On iPhone, open More → Mac and Apple Watch and paste the connection key.", "На iPhone откройте «Ещё» → «Mac и Apple Watch» и вставьте ключ подключения.")}</p>
          </div>
          <Button onClick={() => mac?.postMessage("pair")}>{t("Connect iPhone", "Подключить iPhone")}</Button>
        </div>
      </Section> : null}
      {providers.length ? <DefaultModel /> : null}

      {subscriptions.length ? <Section title={t("Subscriptions", "Подписки")}>
        <div class="rows">
          {subscriptions.map((p) => (
            <SubscriptionRow key={p.id} p={p} />
          ))}
        </div>
      </Section> : null}

      {keyed.length ? <Section title={t("API keys", "API-ключи")}>
        <p class="connection-hint">{t(`Keys go straight to ${secretStoreName()} and never come back to the screen`, `Ключи уходят прямо в ${secretStoreName()} и не возвращаются на экран`)}</p>
        <div class="tiles">
          {keyed.map((p) => (
            <KeyTile key={p.id} p={p} />
          ))}
        </div>
      </Section> : null}

      {local.length ? <Section title={t("On this computer", "На этом компьютере")}>
        <div class="rows">
          {local.map((p) => (
            <LocalRow key={p.id} p={p} />
          ))}
        </div>
      </Section> : null}

      {custom ? <Section title={t("Custom endpoint", "Свой эндпоинт")}><CustomForm p={custom} /></Section> : null}
      </div>
    </Page>
  );
}
