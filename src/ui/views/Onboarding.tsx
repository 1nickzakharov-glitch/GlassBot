// First-run wizard: connect a model, give the assistant a face.
import { useState } from "preact/hooks";
import type { CSSProperties } from "preact";
import type { ProviderInfo } from "../../shared/types.ts";
import { AVATAR_SHAPES } from "../../shared/types.ts";
import { AGENT_PALETTE, randomVisual, SHAPE_PATHS } from "../../shared/avatar.ts";
import { Avatar, avatarShapeLabel } from "../components/Avatar.tsx";
import { Icon, Logo } from "../components/Icon.tsx";
import { Button } from "../components/primitives.tsx";
import { api } from "../lib/api.ts";
import { data, reportError, saveAgent, saveSettings, setView } from "../state/store.ts";
import { t } from "../lib/i18n.ts";

type Tone = "ok" | "warn" | "off";

interface Option {
  id: string;
  name: string;
  text: string;
  state: string;
  tone: Tone;
  ready: boolean;
  subscription: boolean;
}

function stateOf(p: ProviderInfo): [string, Tone] {
  if (p.status === "ok") return [t("Ready", "Готово"), "ok"];
  if (p.status === "needs-auth") return [t("Needs a key", "Нужен ключ"), "warn"];
  if (p.status === "not-installed") return [t("Not installed", "Не установлен"), "off"];
  if (p.status === "blocked") return [t("Not available", "Недоступно"), "off"];
  return [t("Checking…", "Проверка…"), "off"];
}

function options(providers: ProviderInfo[]): Option[] {
  const out: Option[] = [];
  for (const p of providers.filter((x) => x.kind === "subscription")) {
    const [state, tone] = stateOf(p);
    out.push({
      id: p.id,
      name: p.name,
      text: p.status === "ok" ? t("Runs the official app you are already signed into", "Запускает официальное приложение, в которое вы уже вошли") : (p.detail ?? ""),
      state,
      tone,
      ready: p.status === "ok",
      subscription: true,
    });
  }
  const keyed = providers.filter((x) => x.kind !== "subscription" && x.kind !== "mock");
  if (keyed.length) {
    const ready = keyed.filter((p) => p.status === "ok");
    const [state, tone] = ready.length
      ? [t(`${ready.length} connected`, `Подключено: ${ready.length}`), "ok" as Tone]
      : [t("Add a key in Connections", "Добавьте ключ в «Подключениях»"), "warn" as Tone];
    out.push({
      id: ready[0]?.id ?? keyed[0]!.id,
      name: t("API key or local model", "API-ключ или локальная модель"),
      text: t("Anthropic, OpenAI, Google, OpenRouter, xAI, Groq, Mistral, Ollama, LM Studio or any compatible endpoint", "Anthropic, OpenAI, Google, OpenRouter, xAI, Groq, Mistral, Ollama, LM Studio или любой совместимый адрес"),
      state,
      tone,
      ready: true,
      subscription: false,
    });
  }
  return out;
}

export function Onboarding() {
  const providers = data.providers.value;
  const [step, setStep] = useState(0);
  const [choice, setChoice] = useState<string | null>(() => {
    const saved = data.settings.value?.defaultProviderId;
    if (saved && data.providers.value.some((p) => p.id === saved && p.status === "ok")) return saved;
    // the first connection that already works, so "Continue" always leads to a working setup
    return (data.providers.value.find((p) => p.kind === "subscription" && p.status === "ok") ?? data.providers.value.find((p) => p.kind !== "mock" && p.status === "ok"))?.id ?? null;
  });
  const [visual, setVisual] = useState(() => data.agents.value[0]?.visual ?? randomVisual());
  const [busy, setBusy] = useState(false);
  const list = options(providers);
  const first = data.agents.value[0];
  const chosen = list.find((o) => o.id === choice);

  const finish = async (toConnections: boolean): Promise<void> => {
    setBusy(true);
    if (choice && chosen?.ready) await saveSettings({ defaultProviderId: choice });
    if (first) await saveAgent(first.id, { visual });
    try {
      await api.finishOnboarding();
    } catch (err) {
      reportError(err, "Setup could not be saved", "Не удалось сохранить настройку");
      setBusy(false);
      return;
    }
    data.onboarded.value = true;
    setBusy(false);
    if (toConnections) setView("connections");
  };

  return (
    <div class="app">
      <div class="onboarding" style={{ "--ob": visual.color } as CSSProperties}>
        <div class="onb-inner">
          <div class="onb-brand">
            <Logo size={40} />
            <span class="onb-brand-name">GlassBot</span>
          </div>
          <div class="onb-step" aria-label={t("Step", "Шаг")}>
            <i class={step === 0 ? "is-on" : ""} />
            <i class={step === 1 ? "is-on" : ""} />
            <span>
              {step + 1} / 2
            </span>
          </div>

          {step === 0 ? (
            <>
              <h1 class="onb-title">{t("Connect a model", "Подключите модель")}</h1>
              <p class="onb-sub">{t("Agents answer through it. You can add more or switch any time.", "Через неё отвечают агенты. Можно добавить другие и менять в любой момент.")}</p>
              <div class="onb-panel">
                <div class="ob-cards" role="radiogroup" aria-label={t("Connection", "Подключение")}>
                  {list.map((o) => (
                    <button key={o.id} type="button" role="radio" aria-checked={choice === o.id} class={`ob-card${choice === o.id ? " is-on" : ""}`} disabled={!o.ready} onClick={() => setChoice(o.id)}>
                      <span class="ob-mark">
                        {o.subscription ? o.name.slice(0, 1) : <Icon name="key-round" size={17} />}
                      </span>
                      <span class="ob-name">{o.name}</span>
                      <span class="ob-text">{o.text}</span>
                      <span class={`ob-state is-${o.tone}`}>
                        <span class={`conn-dot is-${o.tone === "ok" ? "ok" : o.tone === "warn" ? "warn" : "off"}`} />
                        {o.state}
                      </span>
                      {choice === o.id ? (
                        <span class="ob-tick">
                          <Icon name="check" size={12} stroke={3} />
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
                {list.some((o) => o.subscription && o.ready) ? (
                  <p class="onb-note">{t("GlassBot launches the official app you are signed into. It never sees, reads or stores your login.", "GlassBot запускает официальное приложение, в которое вы вошли. Логин не читается и не сохраняется.")}</p>
                ) : null}
                <div class="onb-actions">
                  <Button variant="ghost" onClick={() => void finish(false)}>
                    {t("Skip for now", "Пока пропустить")}
                  </Button>
                  <Button variant="primary" iconAfter="arrow-right" loading={busy} onClick={() => setStep(1)}>
                    {t("Continue", "Продолжить")}
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <>
              <h1 class="onb-title">{t("Give your assistant a face", "Дайте ассистенту лицо")}</h1>
              <p class="onb-sub">{t("Every agent has its own shape and color. You can change this later in its settings.", "У каждого агента своя форма и цвет. Потом это меняется в его настройках.")}</p>
              <div class="onb-panel">
                <div class="ob-face" style={{ "--agent": visual.color } as CSSProperties}>
                  <Avatar visual={visual} size={148} live />
                  <div class="ob-tools">
                    <div class="editor-label">{t("Shape", "Форма")}</div>
                    <div class="shape-grid" role="radiogroup" aria-label={t("Shape", "Форма")}>
                      {AVATAR_SHAPES.map((shape) => (
                        <button key={shape} type="button" role="radio" aria-checked={visual.shape === shape} aria-label={avatarShapeLabel(shape)} class={`shape-btn${visual.shape === shape ? " is-on" : ""}`} onClick={() => setVisual({ ...visual, shape })}>
                          <svg width="26" height="26" viewBox="0 0 48 48" aria-hidden="true">
                            <path d={SHAPE_PATHS[shape]} fill="currentColor" />
                          </svg>
                        </button>
                      ))}
                    </div>
                    <div class="editor-label" style={{ marginTop: "14px" }}>{t("Color", "Цвет")}</div>
                    <div class="swatches" role="radiogroup" aria-label={t("Color", "Цвет")}>
                      {AGENT_PALETTE.map((color) => (
                        <button key={color} type="button" role="radio" aria-checked={visual.color === color} aria-label={color} class={`swatch${visual.color === color ? " is-on" : ""}`} style={{ background: color }} onClick={() => setVisual({ ...visual, color })} />
                      ))}
                    </div>
                    <div>
                      <Button size="sm" icon="dices" onClick={() => setVisual(randomVisual())}>
                        {t("Surprise me", "Случайный вид")}
                      </Button>
                    </div>
                  </div>
                </div>
                <div class="onb-actions">
                  <Button onClick={() => setStep(0)}>
                    <Icon name="arrow-left" size={15} />
                    {t("Back", "Назад")}
                  </Button>
                  <Button variant="primary" iconAfter="arrow-right" loading={busy} onClick={() => void finish(chosen?.subscription === false && chosen?.tone !== "ok")}>
                    {t("Start chatting", "Начать")}
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
