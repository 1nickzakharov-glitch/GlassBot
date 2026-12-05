// Agent editor: a two-column dialog — the agent's face and identity on the left,
// how it thinks and what it is allowed to do on the right. One screen, no tabs.
import { useMemo, useState } from "preact/hooks";
import type { CSSProperties, ComponentChild } from "preact";
import type { Agent, Effort, ModelSelection, Perm, ProviderInfo } from "../../shared/types.ts";
import { AVATAR_SHAPES } from "../../shared/types.ts";
import { AGENT_PALETTE, randomVisual, SHAPE_PATHS } from "../../shared/avatar.ts";
import { Avatar, avatarShapeLabel } from "../components/Avatar.tsx";
import { Icon } from "../components/Icon.tsx";
import { Button, IconButton, Segmented, Select, TextField, Toggle, type SegmentOption } from "../components/primitives.tsx";
import { Confirm, Dialog, DialogClose, Menu, type MenuItem } from "../components/overlay.tsx";
import { agentById, data, deleteAgent, effectiveProvider, saveAgent, toast, ui } from "../state/store.ts";
import { t } from "../lib/i18n.ts";
import { Quota } from "./Connections.tsx";
import { skillLabel } from "../lib/skills.ts";

// built per render, so they follow a language switch (module-level constants would freeze the first language)
const effortOptions = (): SegmentOption<Effort>[] => [
  { value: "auto", label: t("Auto", "Авто") },
  { value: "low", label: t("Low", "Низкая") },
  { value: "medium", label: t("Medium", "Средняя") },
  { value: "high", label: t("High", "Высокая") },
];

const permOptions = (): SegmentOption<Perm>[] => [
  { value: "deny", label: t("Deny", "Запрет") },
  { value: "ask", label: t("Ask", "Спрашивать") },
  { value: "allow", label: t("Allow", "Разрешить") },
];

type PermKey = keyof Agent["permissions"];

const PERMISSIONS: Array<{ key: PermKey; icon: string; title: [string, string]; text: [string, string] }> = [
  { key: "files", icon: "folder", title: ["Files", "Файлы"], text: ["Read, create and edit files in the workspace", "Читать, создавать и менять файлы в рабочей папке"] },
  { key: "exec", icon: "terminal", title: ["Commands", "Команды"], text: ["Run terminal commands", "Запускать команды в терминале"] },
  { key: "browser", icon: "panel-right", title: ["Browser", "Браузер"], text: ["Open and operate web pages", "Открывать страницы и действовать в браузере"] },
  { key: "web", icon: "globe", title: ["Web search", "Поиск в интернете"], text: ["Search and fetch pages to answer", "Искать и загружать страницы для ответа"] },
];

function newAgent(): Agent {
  return {
    id: "",
    name: "",
    role: "",
    persona: "",
    greeting: "",
    visual: randomVisual(),
    createdAt: 0,
    effort: "auto",
    skills: [],
    permissions: { files: "ask", exec: "ask", browser: "ask", web: "allow" },
    memory: { enabled: true, facts: [] },
  };
}

function clone(a: Agent): Agent {
  return { ...a, skills: [...a.skills], permissions: { ...a.permissions }, memory: { ...a.memory, facts: [...a.memory.facts] } };
}

/* ── pieces ── */

function Label({ children }: { children: ComponentChild }) {
  return <div class="editor-label">{children}</div>;
}

function ModelField({ draft, set, providers }: { draft: Agent; set: (patch: Partial<Agent>) => void; providers: ProviderInfo[] }) {
  const provider = providers.find((p) => p.id === draft.providerId);
  const choices = providers.filter((p) => draft.accessMode !== "chat" || !p.agentic || p.kind === "mock" || p.id === draft.providerId);
  const providerOptions: SegmentOption[] = [
    { value: "", label: t("App default", "По умолчанию приложения") },
    ...choices.map((p) => ({ value: p.id, label: p.status === "ok" ? p.name : `${p.name} · ${t("not connected", "не подключён")}`, disabled: p.status !== "ok" || (draft.accessMode === "chat" && p.agentic && p.kind !== "mock") })),
  ];
  const models = provider?.models.slice(0, 300) ?? [];
  const modelOptions: SegmentOption[] = [{ value: "", label: t("Default model", "Модель по умолчанию"), disabled: false }, ...models.map((m) => ({ value: m.id, label: m.label || m.id }))];
  return (
    <div class="model-field">
      <Select
        value={draft.providerId ?? ""}
        options={providerOptions}
        onChange={(id) => set({ providerId: id || undefined, model: undefined })}
      />
      {provider && models.length ? <Select value={draft.model ?? ""} options={modelOptions} onChange={(id) => set({ model: id || undefined })} /> : null}
      <Segmented<Effort> value={draft.effort} options={effortOptions()} onChange={(effort) => set({ effort })} label={t("Reasoning effort", "Глубина размышлений")} />
    </div>
  );
}

function ExtraModel({ label, value, providers, onChange }: { label: string; value?: ModelSelection | null; providers: ProviderInfo[]; onChange: (value: ModelSelection | null) => void }) {
  const compatible = providers.filter((p) => !p.agentic);
  const selected = compatible.find((p) => p.id === value?.providerId);
  const options = [{ value: "", label: t("Off", "Выключена") }, ...compatible.map((p) => ({ value: p.id, label: p.name, disabled: p.status !== "ok" }))];
  if (value && !selected) options.push({ value: value.providerId, label: value.providerId, disabled: true });
  const models = selected?.models.slice(0, 300).map((m) => ({ value: m.id, label: m.label || m.id })) ?? [];
  if (value?.model && !models.some((m) => m.value === value.model)) models.unshift({ value: value.model, label: value.model });
  return <div class="model-field">
    <Label>{label}</Label>
    <Select label={label} value={value?.providerId ?? ""} options={options} onChange={(providerId) => onChange(providerId ? { providerId } : null)} />
    {selected && models.length ? <Select label={`${label} · ${t("Model", "Модель")}`} value={value?.model ?? ""} options={[
      { value: "", label: t("Default model", "Модель по умолчанию") }, ...models,
    ]} onChange={(model) => onChange({ providerId: selected.id, model: model || undefined })} /> : null}
    {selected ? <Quota p={selected} /> : null}
  </div>;
}

/* ── editor ── */

function Editor({ agentId }: { agentId: string | null }) {
  const stored = agentId ? agentById(agentId) : undefined;
  const base = useMemo<Agent>(() => (stored ? clone(stored) : newAgent()), [stored]);
  const [draft, setDraft] = useState<Agent>(base);
  const [facts, setFacts] = useState(stored?.memory.facts.join("\n") ?? "");
  const [busy, setBusy] = useState(false);
  const [nameInvalid, setNameInvalid] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const providers = data.providers.value;
  const skills = data.skills.value;
  const isNew = !agentId;

  const set = (patch: Partial<Agent>): void => setDraft((d) => ({ ...d, ...patch }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(base) || facts !== base.memory.facts.join("\n");
  const close = (): void => {
    ui.editor.value = null;
  };
  const requestClose = (): void => {
    if (dirty && !confirmClose) setConfirmClose(true);
    else close();
  };

  const payload = (): Partial<Agent> => ({
    name: draft.name.trim(),
    role: draft.role.trim(),
    persona: draft.persona.trim(),
    greeting: draft.greeting.trim(),
    visual: draft.visual,
    providerId: draft.providerId ?? "",
    model: draft.model ?? "",
    effort: draft.effort,
    accessMode: draft.accessMode ?? "provider",
    fallback: draft.fallback ?? null,
    helper: draft.helper ?? null,
    skills: draft.skills,
    permissions: draft.permissions,
    memory: { enabled: draft.memory.enabled, facts: facts.split("\n").map((s) => s.trim()).filter(Boolean) },
  });

  const save = async (): Promise<void> => {
    if (!draft.name.trim()) {
      setNameInvalid(true);
      return;
    }
    setBusy(true);
    const agent = await saveAgent(agentId, payload());
    setBusy(false);
    if (!agent) return;
    toast("success", isNew ? t(`${agent.name} joined your team`, `${agent.name} теперь в команде`) : t("Saved", "Сохранено"));
    close();
  };

  const duplicate = async (): Promise<void> => {
    const agent = await saveAgent(null, { ...payload(), name: `${draft.name.trim() || t("New agent", "Новый агент")} 2` });
    if (agent) {
      toast("success", t("Duplicated", "Дублировано"));
      close();
    }
  };

  const more: MenuItem[] = [];
  if (!isNew) {
    more.push({ icon: "share", label: t("Share saved agent", "Поделиться сохранённым агентом"), onSelect: () => (ui.shareAgentId.value = agentId!) });
  }
  more.push({ icon: "copy", label: t("Duplicate", "Дублировать"), onSelect: () => void duplicate() });

  const provider = effectiveProvider(draft);
  const free = provider?.status !== "ok";
  const risky = (["exec", "files", "browser"] as PermKey[]).filter((k) => draft.permissions[k] === "allow");

  return (
    <Dialog onClose={requestClose} width={920} bare class="agent-editor">
      <header class="editor-head">
        <div class="u-grow">
          <h2 class="dialog-title">{isNew ? t("New agent", "Новый агент") : draft.name}</h2>
          <div class="dialog-subtitle">{isNew ? t("Give it a face, a job and the tools it needs", "Дайте ему лицо, роль и нужные инструменты") : t("Changes apply to the next answer", "Изменения действуют со следующего ответа")}</div>
        </div>
        <Menu items={more} trigger={({ toggle }) => <IconButton icon="ellipsis" size={30} iconSize={17} label={t("More", "Ещё")} tipPos="bottom" onClick={toggle} />} />
        <DialogClose onClick={requestClose} />
      </header>

      <div class="editor-columns">
        {/* left: who it is */}
        <div class="editor-left" style={{ "--agent": draft.visual.color } as CSSProperties}>
          <div class="editor-face">
            <Avatar visual={draft.visual} size={136} live />
          </div>
          <label class="editor-field">
            <Label>{t("Name", "Имя")}</Label>
          <TextField
            value={draft.name}
            placeholder={t("Name", "Имя")}
            maxLength={48}
            invalid={nameInvalid}
            autoFocus={isNew}
            aria-label={t("Name", "Имя")}
            onInput={(name) => {
              setNameInvalid(false);
              set({ name });
            }}
          />
          </label>
          <label class="editor-field">
            <Label>{t("Role", "Роль")}</Label>
            <TextField value={draft.role} placeholder={t("One line shown under the name", "Одна строка под именем")} maxLength={140} onInput={(role) => set({ role })} />
          </label>

          <Label>{t("Shape", "Форма")}</Label>
          <div class="shape-grid" role="radiogroup" aria-label={t("Shape", "Форма")}>
            {AVATAR_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                role="radio"
                aria-checked={draft.visual.shape === shape}
                aria-label={avatarShapeLabel(shape)}
                class={`shape-btn${draft.visual.shape === shape ? " is-on" : ""}`}
                onClick={() => set({ visual: { ...draft.visual, shape } })}
              >
                <svg width="26" height="26" viewBox="0 0 48 48" aria-hidden="true">
                  <path d={SHAPE_PATHS[shape]} fill="currentColor" />
                </svg>
              </button>
            ))}
          </div>

          <Label>{t("Color", "Цвет")}</Label>
          <div class="swatches" role="radiogroup" aria-label={t("Color", "Цвет")}>
            {AGENT_PALETTE.map((color) => (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={draft.visual.color === color}
                aria-label={color}
                class={`swatch${draft.visual.color === color ? " is-on" : ""}`}
                style={{ background: color }}
                onClick={() => set({ visual: { ...draft.visual, color } })}
              />
            ))}
          </div>
          <div>
            <Button size="sm" icon="dices" onClick={() => set({ visual: randomVisual() })}>
              {t("Surprise me", "Случайный вид")}
            </Button>
          </div>
        </div>

        {/* right: how it works */}
        <div class="editor-right">
          <label class="editor-field">
            <Label>{t("Persona", "Инструкции")}</Label>
            <TextField value={draft.persona} rows={7} placeholder={t("How the agent behaves, what it knows, how it should answer…", "Как агент себя ведёт, что знает и как отвечает…")} onInput={(persona) => set({ persona })} />
          </label>
          <label class="editor-field">
            <Label>{t("First message", "Первое сообщение")}</Label>
            <TextField value={draft.greeting} rows={2} placeholder={t("Shown in a fresh chat; leave empty for none", "Показывается в новом чате; можно оставить пустым")} onInput={(greeting) => set({ greeting })} />
          </label>

          <div class="editor-field">
            <Label>{t("Model", "Модель")}</Label>
            <ModelField draft={draft} set={set} providers={providers} />
            {provider ? <Quota p={provider} /> : null}
            <details class="editor-models" open={draft.fallback || draft.helper ? true : undefined}>
              <summary>{t("Fallback and helper", "Резервная модель и помощник")}</summary>
              <ExtraModel label={t("Fallback model", "Резервная модель")} value={draft.fallback} providers={providers} onChange={(fallback) => set({ fallback })} />
              <p class="field-hint">{t("Used when a text model is unavailable or hits its limit before sending an answer.", "Подменяет текстовую модель при недоступности или лимите до начала ответа.")}</p>
              <ExtraModel label={t("Room routing helper", "Помощник в комнате")} value={draft.helper} providers={providers} onChange={(helper) => set({ helper })} />
              <p class="field-hint">{t("Set on the room’s first agent. It picks one respondent for messages without @mentions.", "Задаётся у первого агента комнаты. Выбирает одного отвечающего на сообщения без @отметки.")}</p>
            </details>
            {free ? <div class="field-hint is-warn">{t("This agent has no working model. Connect one in Connections.", "У этого агента нет рабочей модели. Подключите её во вкладке «Подключения».")}</div> : null}
          </div>

          <div class="editor-field">
            <Label>{t("Skills", "Навыки")}</Label>
            {skills.length ? (
              <div class="skill-toggles">
                {skills.map((s) => {
                  const on = draft.skills.includes(s.id);
                  const label = skillLabel(s);
                  return (
                    <button key={s.id} type="button" class={`skill-toggle${on ? " is-on" : ""}`} aria-pressed={on} data-tip={label.description} onClick={() => set({ skills: on ? draft.skills.filter((x) => x !== s.id) : [...draft.skills, s.id] })}>
                      <span class="skill-toggle-check">{on ? <Icon name="check" size={11} stroke={3} /> : null}</span>
                      <Icon name={label.icon} size={14} />
                      <span class="u-truncate">{label.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div class="field-hint">{t("No skills installed yet", "Навыки ещё не установлены")}</div>
            )}
          </div>

          <div class="editor-field">
            <div class="editor-label-row">
              <Label>{t("Memory", "Память")}</Label>
              <Toggle checked={draft.memory.enabled} label={t("Memory", "Память")} onChange={(enabled) => set({ memory: { ...draft.memory, enabled } })} />
            </div>
            <div class="fold">
              <div class="fold-inner">
                <TextField value={facts} rows={3} disabled={!draft.memory.enabled} placeholder={t("One fact per line — what the agent should remember about you", "По одному факту в строке — что агенту стоит помнить о вас")} onInput={setFacts} />
              </div>
            </div>
          </div>

          <div class="editor-field">
            <Label>{t("Permissions", "Разрешения")}</Label>
            <div class="field-hint">{t("Claude Code can ask in chat. Codex and Gemini use their own CLI restrictions. API models run as text chat.", "Claude Code может спрашивать в чате. Codex и Gemini используют ограничения своих CLI. Модели по API работают в текстовом режиме.")}</div>
            <Segmented<"chat" | "provider"> label={t("Access mode", "Режим доступа")} value={draft.accessMode ?? "provider"}
              options={[{ value: "chat", label: t("Chat only", "Только чат") }, { value: "provider", label: t("Provider tools", "Инструменты движка") }]}
              onChange={(accessMode) => {
                const selected = providers.find((p) => p.id === draft.providerId);
                set(accessMode === "chat" && selected?.agentic && selected.kind !== "mock" ? { accessMode, providerId: undefined, model: undefined } : { accessMode });
              }} />
            {draft.accessMode !== "chat" ? <div class="perm-list">
              {PERMISSIONS.map((p) => (
                <div key={p.key} class="perm">
                  <span class="perm-icon">
                    <Icon name={p.icon} size={15} />
                  </span>
                  <span class="perm-text">
                    <span class="perm-title">{t(...p.title)}</span>
                  </span>
                  <Segmented<Perm> value={draft.permissions[p.key]} options={permOptions()} onChange={(value) => set({ permissions: { ...draft.permissions, [p.key]: value } })} label={t(...p.title)} />
                </div>
              ))}
            </div> : <div class="field-hint">{t("Uses a text engine with no filesystem or command tools.", "Используется текстовый движок без инструментов доступа к файлам и терминалу.")}</div>}
            {draft.accessMode !== "chat" && risky.length ? (
              <div class="perm-note">
                <Icon name="shield" size={13} />
                <span>{t("Marked Allow: ", "Отмечено «Разрешить»: ") + risky.map((k) => t(...PERMISSIONS.find((p) => p.key === k)!.title)).join(", ")}</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <footer class="editor-foot">
        {isNew ? (
          <span class="u-caption">{t("The agent gets its own chat", "У агента будет свой чат")}</span>
        ) : (
          <Button size="sm" variant="danger" icon="trash-2" onClick={() => setConfirmDelete(true)}>
            {t("Delete agent", "Удалить агента")}
          </Button>
        )}
        <span class="u-grow" />
        <Button onClick={requestClose}>{t("Cancel", "Отмена")}</Button>
        <Button variant="primary" icon="check" loading={busy} disabled={!draft.name.trim()} onClick={() => void save()}>
          {isNew ? t("Create agent", "Создать агента") : t("Save", "Сохранить")}
        </Button>
      </footer>

      {confirmClose ? (
        <Confirm
          title={t("Discard changes?", "Отменить изменения?")}
          body={t("What you changed in this agent will be lost.", "Изменения агента не сохранятся.")}
          confirmLabel={t("Discard", "Не сохранять")}
          danger
          onConfirm={close}
          onClose={() => setConfirmClose(false)}
        />
      ) : null}
      {confirmDelete ? (
        <Confirm
          title={t(`Delete ${draft.name}?`, `Удалить ${draft.name}?`)}
          body={t("Its chats and memory are deleted with it. This can't be undone.", "Его чаты и память удалятся вместе с ним. Отменить не получится.")}
          confirmLabel={t("Delete", "Удалить")}
          danger
          onConfirm={() => void deleteAgent(agentId!)}
          onClose={() => setConfirmDelete(false)}
        />
      ) : null}
    </Dialog>
  );
}

export function AgentEditor() {
  const target = ui.editor.value;
  if (!target) return null;
  return <Editor key={target.agentId ?? "new"} agentId={target.agentId} />;
}

