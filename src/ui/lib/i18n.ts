// Minimal i18n: English is the key, the Russian text sits next to it at the call site.
import { signal } from "@preact/signals";

export type Lang = "ru" | "en";

/** The boot script already put the resolved language on <html>, so the first render is in the right one. */
export const lang = signal<Lang>(typeof document !== "undefined" && document.documentElement.lang === "en" ? "en" : "ru");

export function resolveLang(setting: "auto" | "ru" | "en"): Lang {
  if (setting === "ru" || setting === "en") return setting;
  return (navigator.language || "en").toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function setLang(next: Lang): void {
  lang.value = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem("glasshouse.lang", next);
  } catch {
    // storage unavailable: the boot script falls back to the browser language
  }
}

/** t("Chats", "Чаты") — reactive: components re-render when the language changes. */
export function t(en: string, ru?: string): string {
  return lang.value === "ru" ? (ru ?? en) : en;
}

/** Russian plural forms: one / few / many. */
export function plural(n: number, forms: [string, string, string], langCode: Lang = lang.value): string {
  if (langCode !== "ru") return n === 1 ? forms[0] : forms[1];
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return forms[1];
  return forms[2];
}

/** Scales a phrase to a number: count(["1 chat", "N chats"], ["чат", "чата", "чатов"], n, 3) → "3 чата". */
export function count(en: [string, string], ru: [string, string, string], n: number): string {
  const langCode = lang.value;
  const form = langCode === "ru" ? plural(n, ru, "ru") : n === 1 ? en[0] : en[1];
  return `${n.toLocaleString(langCode === "ru" ? "ru-RU" : "en-US")} ${form}`;
}
