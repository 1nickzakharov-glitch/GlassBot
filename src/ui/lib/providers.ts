// Everything the UI says about a provider lives here, so it follows the interface language
// (the daemon only knows status codes and technical details).
import type { ProviderInfo, ProviderStatus } from "../../shared/types.ts";
import { t } from "./i18n.ts";

export interface ProviderCopy {
  monogram: string;
  /** [English, Russian] */
  vendor: [string, string];
  about: [string, string];
  /** where to get a key */
  keyUrl?: string;
  /** compliance note shown under subscriptions */
  note?: [string, string];
  /** icon for local / custom entries */
  icon?: string;
}

const COPY: Record<string, ProviderCopy> = {
  "claude-code": {
    monogram: "A",
    vendor: ["Anthropic", "Anthropic"],
    about: ["Your Claude Pro or Max plan, through the official Claude Code app installed on this computer.", "Тариф Claude Pro или Max через официальное приложение Claude Code на этом компьютере."],
    note: [
      "GlassBot runs the app you are already signed into. It never reads, shows or stores your login.",
      "GlassBot запускает приложение, в которое вы уже вошли. Логин не читается, не показывается и не сохраняется.",
    ],
  },
  codex: {
    monogram: "O",
    vendor: ["OpenAI", "OpenAI"],
    about: ["Your ChatGPT Plus or Pro plan, through the official Codex app installed on this computer.", "Тариф ChatGPT Plus или Pro через официальное приложение Codex на этом компьютере."],
    note: [
      "OpenAI does not document third-party use of this sign-in. It runs your own app and may stop working if OpenAI changes it.",
      "OpenAI не описывает использование этого входа сторонними приложениями. Запускается ваше же приложение; если OpenAI его изменит, путь может перестать работать.",
    ],
  },
  "gemini-cli": {
    monogram: "G",
    vendor: ["Google", "Google"],
    about: ["Your Google account through the open-source Gemini CLI (Apache-2.0).", "Аккаунт Google через открытый Gemini CLI (Apache-2.0)."],
    note: [
      "Google has retired this client for free accounts; it keeps working for billed accounts.",
      "Google закрыл этот клиент для бесплатных аккаунтов; он работает для платных аккаунтов.",
    ],
  },
  anthropic: { monogram: "A", vendor: ["Anthropic", "Anthropic"], about: ["Claude models, billed per token by Anthropic.", "Модели Claude, оплата за токены в Anthropic."], keyUrl: "https://console.anthropic.com/settings/keys" },
  openai: { monogram: "O", vendor: ["OpenAI", "OpenAI"], about: ["GPT models, billed per token by OpenAI.", "Модели GPT, оплата за токены в OpenAI."], keyUrl: "https://platform.openai.com/api-keys" },
  google: { monogram: "G", vendor: ["Google", "Google"], about: ["Gemini models, billed per token by Google.", "Модели Gemini, оплата за токены в Google."], keyUrl: "https://aistudio.google.com/apikey" },
  openrouter: { monogram: "R", vendor: ["OpenRouter", "OpenRouter"], about: ["Hundreds of models from many vendors with one key.", "Сотни моделей разных вендоров по одному ключу."], keyUrl: "https://openrouter.ai/keys" },
  xai: { monogram: "X", vendor: ["xAI", "xAI"], about: ["Grok models, billed per token by xAI.", "Модели Grok, оплата за токены в xAI."], keyUrl: "https://console.x.ai/" },
  groq: { monogram: "Q", vendor: ["Groq", "Groq"], about: ["Open models at very low latency, billed per token by Groq.", "Открытые модели с очень низкой задержкой, оплата за токены в Groq."], keyUrl: "https://console.groq.com/keys" },
  deepseek: { monogram: "D", vendor: ["DeepSeek", "DeepSeek"], about: ["DeepSeek models, billed per token by DeepSeek.", "Модели DeepSeek, оплата за токены в DeepSeek."], keyUrl: "https://platform.deepseek.com/api_keys" },
  mistral: { monogram: "M", vendor: ["Mistral AI", "Mistral AI"], about: ["Mistral models, billed per token by Mistral.", "Модели Mistral, оплата за токены в Mistral."], keyUrl: "https://console.mistral.ai/api-keys/" },
  ollama: { monogram: "L", vendor: ["On this computer", "На этом компьютере"], about: ["Open models served by Ollama. No key, no cost.", "Открытые модели через Ollama. Без ключа и без оплаты."], icon: "laptop" },
  lmstudio: { monogram: "L", vendor: ["On this computer", "На этом компьютере"], about: ["Models served by LM Studio. No key, no cost.", "Модели через LM Studio. Без ключа и без оплаты."], icon: "laptop" },
  custom: { monogram: "+", vendor: ["Any provider", "Любой провайдер"], about: ["Any OpenAI-compatible API: a proxy, a company gateway, a self-hosted model.", "Любой API, совместимый с OpenAI: прокси, шлюз компании, своя модель."], icon: "plug" },
};

const NAMES: Record<string, [string, string]> = {
  mock: ["Test model", "Тестовая модель"],
  custom: ["Custom provider", "Свой провайдер"],
  "google-api": ["Google Gemini", "Google Gemini"],
};

export function providerCopy(id: string): ProviderCopy {
  return COPY[id] ?? { monogram: id.slice(0, 1).toUpperCase(), vendor: ["", ""], about: ["", ""] };
}

export function providerName(p: ProviderInfo): string {
  const known = NAMES[p.id];
  if (known) return t(...known);
  return p.name;
}

export function statusText(p: ProviderInfo): { text: string; tone: "ok" | "warn" | "off" | "danger" } {
  const s: ProviderStatus = p.status;
  if (s === "ok") return { text: t("Connected", "Подключено"), tone: "ok" };
  if (s === "unchecked") return { text: t("Not checked", "Не проверено"), tone: "off" };
  if (s === "checking") return { text: t("Checking…", "Проверяем…"), tone: "off" };
  if (s === "needs-auth") return { text: t("Needs a key", "Нужен ключ"), tone: "warn" };
  if (s === "not-configured") return { text: t("Not set up", "Не настроено"), tone: "warn" };
  if (s === "not-installed") return { text: t("Not installed", "Не установлен"), tone: "off" };
  if (s === "blocked") return { text: t("Not available", "Недоступно"), tone: "danger" };
  if (p.kind === "local") return { text: t("Not running", "Не запущен"), tone: "warn" };
  return { text: t("Not reachable", "Нет связи"), tone: "danger" };
}
