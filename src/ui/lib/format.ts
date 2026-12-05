// Locale-aware formatting for the UI. Reading the `lang` signal makes every helper re-run on language switch.
import { lang, t } from "./i18n.ts";

const locale = (): string => (lang.value === "ru" ? "ru-RU" : "en-US");

const dayNumber = (d: Date): number => Math.floor((d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000);

/** Identifies the local day of a timestamp (for chat dividers). */
export const dayKey = (ts: number): number => dayNumber(new Date(ts));

export function timeLabel(ts: number): string {
  return new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit" }).format(ts);
}

/** Chat divider: Today / Yesterday / 5 Mar / 5 Mar 2025. */
export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  const diff = dayNumber(n) - dayNumber(d);
  if (diff === 0) return t("Today", "Сегодня");
  if (diff === 1) return t("Yesterday", "Вчера");
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === n.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" };
  return new Intl.DateTimeFormat(locale(), opts).format(d);
}

/** Sidebar column: 14:05 today, Mon this week, 5 Mar otherwise. */
export function shortWhen(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  const diff = dayNumber(n) - dayNumber(d);
  if (diff <= 0) return timeLabel(ts);
  if (diff < 7) return new Intl.DateTimeFormat(locale(), { weekday: "short" }).format(d);
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === n.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" };
  return new Intl.DateTimeFormat(locale(), opts).format(d);
}

export function relative(ts: number, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  const sec = Math.round((ts - now) / 1000);
  const abs = Math.abs(sec);
  if (abs < 45) return rtf.format(sec, "second");
  const min = Math.round(sec / 60);
  if (Math.abs(min) < 55) return rtf.format(min, "minute");
  const h = Math.round(sec / 3600);
  if (Math.abs(h) < 22) return rtf.format(h, "hour");
  const days = Math.round(sec / 86_400);
  if (Math.abs(days) < 26) return rtf.format(days, "day");
  const months = Math.round(sec / 2_629_746);
  if (Math.abs(months) < 11) return rtf.format(months, "month");
  return rtf.format(Math.round(sec / 31_556_952), "year");
}

/** Absolute date and time for tooltips. */
export function full(ts: number): string {
  return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(ts);
}

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0).replace(/\.0$/, "")} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  if (m < 60) return `${m} min ${String(s).padStart(2, "0")} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function money(usd: number): string {
  if (!usd) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  if (usd < 1) return `$${usd.toFixed(2)}`;
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** 1.2K / 15.3K style for token counts in compact labels. */
export function compact(n: number): string {
  return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
}
