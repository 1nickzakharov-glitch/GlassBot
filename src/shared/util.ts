// Time, id and text helpers shared by the daemon and the UI.
import type { PhaseCode, Schedule } from "./types.ts";

export function newId(prefix: string): string {
  const buf = new Uint8Array(9);
  crypto.getRandomValues(buf);
  let s = "";
  for (const b of buf) s += b.toString(36).padStart(2, "0").slice(-2);
  return `${prefix}_${s.slice(0, 12)}`;
}

export function uuid(): string {
  return crypto.randomUUID();
}

const pad = (n: number) => String(n).padStart(2, "0");

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtTimeHM(h: number, m: number): string {
  return `${pad(h)}:${pad(m)}`;
}

export function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** "Сегодня", "Вчера" or a short date. */
export function dayLabel(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  if (sameDay(ts, now)) return "Сегодня";
  if (sameDay(ts, now - 86_400_000)) return "Вчера";
  const y = new Date(now).getFullYear();
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === y ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" };
  return d.toLocaleDateString("ru-RU", opts).replace(" г.", "");
}

/** Sidebar-style relative time: "5 мин", "2 ч", "Вчера", "3 мар". */
export function fmtRelative(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "сейчас";
  if (min < 60) return `${min} мин`;
  const h = Math.floor(min / 60);
  if (h < 24 && sameDay(ts, now)) return `${h} ч`;
  if (sameDay(ts, now - 86_400_000)) return "Вчера";
  return dayLabel(ts, now);
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} мс`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1).replace(".", ",") : Math.round(s)} с`;
  const m = Math.floor(s / 60);
  const rs = Math.round(s - m * 60);
  return rs ? `${m} мин ${rs} с` : `${m} мин`;
}

/** "через 5 мин", "через 2 ч", "завтра в 09:00" */
export function fmtUntil(ts: number, now = Date.now()): string {
  const diff = ts - now;
  if (diff <= 0) return "сейчас";
  const min = Math.round(diff / 60_000);
  if (min < 1) return "меньше минуты";
  if (min < 60) return `через ${min} мин`;
  const h = Math.floor(min / 60);
  if (h < 24) return `через ${h} ч`;
  if (h < 48) return `завтра в ${fmtTime(ts)}`;
  return dayLabel(ts, now).toLowerCase() + " в " + fmtTime(ts);
}

export function fmtNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(".0", "").replace(".", ",") + " млн";
  if (n >= 10_000) return Math.round(n / 1000) + " тыс.";
  return n.toLocaleString("ru-RU");
}

export function fmtUsd(n: number): string {
  if (!n) return "$0";
  if (n < 0.01) return "<$0,01";
  return "$" + n.toFixed(2).replace(".", ",");
}

/* ── Schedule ── */

export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

/** ISO weekday index (Mon = 0 … Sun = 6) */
export function isoWeekday(d: Date): number {
  return (d.getDay() + 6) % 7;
}

export function describeSchedule(s: Schedule): string {
  switch (s.kind) {
    case "daily": return `Каждый день · ${s.time}`;
    case "weekly": {
      const days = [...s.days].sort((a, b) => a - b).map((d) => WEEKDAYS[d] ?? "").filter(Boolean);
      const label = days.length === 5 && [0, 1, 2, 3, 4].every((d) => s.days.includes(d)) && !s.days.some((d) => d > 4)
        ? "По будням"
        : days.length === 7 ? "Каждый день" : days.join(", ");
      return `${label} · ${s.time}`;
    }
    case "interval": {
      const m = s.everyMin;
      if (m % 1440 === 0) return `Каждые ${m / 1440} дн`;
      if (m % 60 === 0) return `Каждые ${m / 60} ч`;
      return `Каждые ${m} мин`;
    }
    case "cron": return s.expr;
  }
}

function parseHM(time: string): [number, number] {
  const [h, m] = time.split(":").map(Number);
  return [Math.min(23, Math.max(0, h || 0)), Math.min(59, Math.max(0, m || 0))];
}

/** Next fire time strictly after `from` (local time). */
export function nextRun(s: Schedule, from: number, anchor = from): number {
  const d = new Date(from);
  switch (s.kind) {
    case "daily": {
      const [h, m] = parseHM(s.time);
      const t = new Date(d);
      t.setHours(h, m, 0, 0);
      if (t.getTime() <= from) t.setDate(t.getDate() + 1);
      return t.getTime();
    }
    case "weekly": {
      const days = new Set(s.days);
      if (!days.size) return from + 86_400_000;
      const [h, m] = parseHM(s.time);
      for (let i = 0; i < 8; i++) {
        const t = new Date(d);
        t.setDate(t.getDate() + i);
        t.setHours(h, m, 0, 0);
        if (t.getTime() > from && days.has(isoWeekday(t))) return t.getTime();
      }
      return from + 7 * 86_400_000;
    }
    case "interval": {
      const step = Math.max(1, s.everyMin) * 60_000;
      const next = anchor + step;
      return next > from ? next : from + step;
    }
    case "cron":
      return cronNext(s.expr, from);
  }
}

/* Minimal 5-field cron (minute hour dom month dow), local time. Supports * , - / and names for dow/month. */
const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function parseCron(expr: string): number[][] | null {
  const f = expr.trim().toLowerCase().split(/\s+/);
  if (f.length !== 5) return null;
  const limits: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  const names: Array<string[] | null> = [null, null, null, MON, DOW];
  const out: number[][] = [];
  for (let i = 0; i < 5; i++) {
    const [lo, hi] = limits[i]!;
    const values = new Set<number>();
    for (const part of f[i]!.split(",")) {
      const m = /^(\*|\d+|[a-z]{3})(?:-(\d+|[a-z]{3}))?(?:\/(\d+))?$/.exec(part);
      if (!m) return null;
      const table = names[i];
      const val = (v: string): number => {
        if (v === "*") return lo;
        if (/^\d+$/.test(v)) return Number(v);
        if (!table) return NaN;
        const idx = table.indexOf(v);
        // weekday names are 0-based (sun = 0), month names 1-based (jan = 1): the offset is the field minimum
        return idx >= 0 ? idx + lo : NaN;
      };
      let a = val(m[1]!);
      let b = m[2] ? val(m[2]) : m[1] === "*" ? hi : a;
      const step = m[3] ? Number(m[3]) : 1;
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < lo || b > hi || step < 1) return null;
      if (a > b) { const t = a; a = b; b = t; }
      for (let v = a; v <= b; v += step) values.add(v);
    }
    if (!values.size) return null;
    out.push([...values].sort((x, y) => x - y));
  }
  return out;
}

export function isValidCron(expr: string): boolean {
  const p = parseCron(expr);
  return !!p && p.every((x) => x.length > 0);
}

function cronNext(expr: string, from: number): number {
  const p = parseCron(expr);
  if (!p) return from + 86_400_000;
  const [min, hour, dom, mon, dow] = p.map((x) => x ?? []) as [number[], number[], number[], number[], number[]];
  const t = new Date(from);
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  for (let i = 0; i < 527_040; i++) {
    if (min.includes(t.getMinutes()) && hour.includes(t.getHours()) && mon.includes(t.getMonth() + 1)
      && dom.includes(t.getDate()) && dow.includes(t.getDay())) return t.getTime();
    t.setMinutes(t.getMinutes() + 1);
  }
  return from + 365 * 86_400_000;
}

/* ── Text ── */

/** Rough token estimate: Cyrillic is token-dense, Latin is sparse. */
export function estimateTokens(text: string): number {
  let cyr = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0x400 && c <= 0x4ff) || (c >= 0x501 && c <= 0x52f)) cyr++;
    else if (c > 32) other++;
  }
  return Math.ceil(cyr * 0.45 + other * 0.27 + text.length * 0.04);
}

/** Strips markdown for one-line previews. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " [код] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/* ── Run phases ── */

/** Status phrase for a tool call by its name. */
export function phaseForTool(name: string): PhaseCode {
  const n = name.toLowerCase();
  if (n.includes("search")) return "searching";
  if (n.includes("bash") || n.includes("shell") || n.includes("exec")) return "running";
  if (n.includes("write") || n.includes("edit") || n.includes("patch")) return "editing";
  if (n.includes("read") || n.includes("grep") || n.includes("glob") || n.includes("list")) return "reading";
  return "working";
}

/** The initial release passes text attachments to every provider. */
export const MAX_ATTACHMENT_TEXT = 40_000;
