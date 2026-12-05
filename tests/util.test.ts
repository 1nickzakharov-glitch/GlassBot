// src/shared/util.ts: schedules, cron, text helpers and formatters.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Schedule } from "../src/shared/types.ts";
import { dayLabel, describeSchedule, estimateTokens, fmtDuration, fmtRelative, isoWeekday, isValidCron, nextRun, parseCron, plainText } from "../src/shared/util.ts";

/** Local-time timestamp. Months are 1-based here for readability. */
function at(year: number, month: number, day: number, hours = 0, minutes = 0, seconds = 0, ms = 0): number {
  return new Date(year, month - 1, day, hours, minutes, seconds, ms).getTime();
}

/** Local-time fields, so expectations do not depend on the machine's zone. */
function clock(ts: number): { year: number; month: number; day: number; hours: number; minutes: number; seconds: number; ms: number } {
  const d = new Date(ts);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hours: d.getHours(), minutes: d.getMinutes(), seconds: d.getSeconds(), ms: d.getMilliseconds() };
}

const daily = (time: string): Schedule => ({ kind: "daily", time });
const weekly = (days: number[], time: string): Schedule => ({ kind: "weekly", days, time });
const interval = (everyMin: number): Schedule => ({ kind: "interval", everyMin });

test("nextRun: daily fires today when the time is still ahead", () => {
  const from = at(2026, 12, 5, 10, 0);
  assert.deepEqual(clock(nextRun(daily("11:30"), from)), { ...clock(from), hours: 11, minutes: 30 });
});

test("nextRun: daily rolls over to tomorrow once the time has passed", () => {
  const from = at(2026, 12, 5, 10, 0);
  assert.deepEqual(clock(nextRun(daily("09:00"), from)), { year: 2026, month: 12, day: 6, hours: 9, minutes: 0, seconds: 0, ms: 0 });
});

test("nextRun: daily is strictly after `from`, also at the exact minute", () => {
  const exact = at(2026, 12, 5, 9, 0, 0, 0);
  assert.equal(clock(nextRun(daily("09:00"), exact)).day, 6);
  const justAfter = at(2026, 12, 5, 9, 0, 0, 500);
  assert.equal(clock(nextRun(daily("09:00"), justAfter)).day, 6);
  const justBefore = at(2026, 12, 5, 8, 59, 59, 999);
  assert.deepEqual(clock(nextRun(daily("09:00"), justBefore)), { year: 2026, month: 12, day: 5, hours: 9, minutes: 0, seconds: 0, ms: 0 });
});

test("nextRun: daily across midnight", () => {
  const from = at(2026, 12, 31, 23, 30);
  assert.deepEqual(clock(nextRun(daily("00:15"), from)), { year: 2027, month: 1, day: 1, hours: 0, minutes: 15, seconds: 0, ms: 0 });
});

test("nextRun: weekly picks the next allowed weekday", () => {
  const sat = at(2026, 12, 5, 10, 0);
  assert.equal(isoWeekday(new Date(sat)), 5, "fixture: 2026-12-05 is a Saturday");

  // Mon–Fri: the weekend is skipped entirely
  assert.deepEqual(clock(nextRun(weekly([0, 1, 2, 3, 4], "09:00"), sat)), { year: 2026, month: 12, day: 7, hours: 9, minutes: 0, seconds: 0, ms: 0 });
  // Sunday
  assert.equal(clock(nextRun(weekly([6], "09:00"), sat)).day, 6);
  // today, because the time is still ahead
  assert.deepEqual(clock(nextRun(weekly([5], "11:00"), sat)), { ...clock(sat), hours: 11 });
  // today's time has passed → next week
  assert.deepEqual(clock(nextRun(weekly([5], "09:00"), sat)), { year: 2026, month: 12, day: 12, hours: 9, minutes: 0, seconds: 0, ms: 0 });
  // unsorted list: the nearest of Wed / Tue wins
  assert.deepEqual(clock(nextRun(weekly([3, 1], "09:00"), sat)), { year: 2026, month: 12, day: 8, hours: 9, minutes: 0, seconds: 0, ms: 0 });
  // six days ahead
  assert.equal(clock(nextRun(weekly([4], "08:00"), sat)).day, 11);
});

test("nextRun: weekly with no days falls back to one day later", () => {
  const from = at(2026, 12, 5, 10, 0);
  assert.equal(nextRun(weekly([], "09:00"), from), from + 86_400_000);
});

test("nextRun: interval is anchored to the last run and never in the past", () => {
  const from = at(2026, 12, 5, 10, 0);
  // default anchor = from
  assert.equal(nextRun(interval(15), from), from + 15 * 60_000);
  // the anchor is older than one step: one step from `from`, not a burst of catch-up runs
  assert.equal(nextRun(interval(15), from, from - 60 * 60_000), from + 15 * 60_000);
  // the anchor is ahead: continue the cadence
  assert.equal(nextRun(interval(15), from, from + 60 * 60_000), from + 75 * 60_000);
  assert.equal(nextRun(interval(1440), from), from + 86_400_000);
  // nonsense intervals behave like one minute
  assert.equal(nextRun(interval(0), from), from + 60_000);
  assert.equal(nextRun(interval(-5), from), from + 60_000);
});

/* ── cron ── */

test("isValidCron: rejects 4 fields, 6 fields, out-of-range values and garbage", () => {
  for (const bad of ["0 9 * *", "0 9 * * * 2026", "60 * * * *", "0 24 * * *", "0 9 32 * *", "garbage", "", "0 9 * * foo-bar", "*/0 * * * *", "5-1/0 * * * *", "1..2 * * * *", "0 9 0 * *"]) {
    assert.equal(parseCron(bad), null, JSON.stringify(bad));
    assert.equal(isValidCron(bad), false, JSON.stringify(bad));
  }
});

test("parseCron: expands lists, ranges and steps; month and weekday names work in every field", () => {
  // minute / hour / day-of-month take *, digits, lists, ranges and steps
  const p = parseCron("*/5,15-20/3 0,12 1-3 feb mon,wed,fri")!;
  assert.deepEqual(p[0], [0, 5, 10, 15, 18, 20, 25, 30, 35, 40, 45, 50, 55]);
  assert.deepEqual(p[1], [0, 12]);
  assert.deepEqual(p[2], [1, 2, 3]);
  // month names are 1-based (feb = 2), weekday names 0-based (mon = 1)
  assert.deepEqual(p[3], [2]);
  assert.deepEqual(p[4], [1, 3, 5]);
  assert.deepEqual(parseCron("0 9 1 feb MON-FRI")![4], [1, 2, 3, 4, 5]);
  // a reversed range is normalised
  assert.deepEqual(parseCron("50-55 9 1 feb fri-mon")![0], [50, 51, 52, 53, 54, 55]);
});

test("isValidCron: accepts `*`, digits and names in every field, including the plain everyday forms", () => {
  for (const good of ["*/5 * * * *", "0 9 * * 1-5", "0 9 * * mon-fri", "0 9 * * *", "* * * * *", "0 0 29 2 *", "0 9 * * 1,3,5", "30 */6 * * *"]) {
    assert.equal(isValidCron(good), true, good);
  }
});

test("parseCron: `*/5 * * * *` expands to every fifth minute and stars to the full ranges", () => {
  const p = parseCron("*/5 * * * *")!;
  assert.deepEqual(p[0], [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  assert.deepEqual(p[1], Array.from({ length: 24 }, (_, i) => i));
  assert.deepEqual(p[2], Array.from({ length: 31 }, (_, i) => i + 1));
  assert.deepEqual(p[3], Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual(p[4], Array.from({ length: 7 }, (_, i) => i));
});

test("parseCron: `0 9 * * 1-5` is the weekday 09:00 schedule and equals `0 9 * * mon-fri`", () => {
  const numeric = parseCron("0 9 * * 1-5")!;
  assert.deepEqual(numeric, [[0], [9], Array.from({ length: 31 }, (_, i) => i + 1), Array.from({ length: 12 }, (_, i) => i + 1), [1, 2, 3, 4, 5]]);
  assert.deepEqual(parseCron("0 9 * * mon-fri"), numeric);
});

test("parseCron: month names map to calendar months, january = 1", () => {
  assert.deepEqual(parseCron("0 9 1 jan mon")![3], [1]);
  assert.deepEqual(parseCron("0 9 1 dec mon")![3], [12]);
  assert.deepEqual(parseCron("0 9 1 feb-dec mon")![3], [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test("nextRun: cron `0 9 * * *` fires at the next 09:00", () => {
  const cron: Schedule = { kind: "cron", expr: "0 9 * * *" };
  const morning = at(2026, 12, 5, 8, 15);
  assert.deepEqual(clock(nextRun(cron, morning)), { year: 2026, month: 12, day: 5, hours: 9, minutes: 0, seconds: 0, ms: 0 });
  const evening = at(2026, 12, 5, 21, 0);
  assert.deepEqual(clock(nextRun(cron, evening)), { year: 2026, month: 12, day: 6, hours: 9, minutes: 0, seconds: 0, ms: 0 });
  const exact = at(2026, 12, 5, 9, 0, 0, 0);
  assert.equal(clock(nextRun(cron, exact)).day, 6, "strictly after `from`");
});

test("nextRun: an unparsable cron falls back to one day later", () => {
  const from = at(2026, 12, 5, 10, 0);
  assert.equal(nextRun({ kind: "cron", expr: "garbage" }, from), from + 86_400_000);
});

/* ── describeSchedule ── */

test("describeSchedule: daily, weekdays, custom days, interval and raw cron", () => {
  assert.equal(describeSchedule(daily("09:00")), "Каждый день · 09:00");
  assert.equal(describeSchedule(weekly([0, 1, 2, 3, 4], "09:00")), "По будням · 09:00");
  assert.equal(describeSchedule(weekly([4, 2, 0, 3, 1], "09:00")), "По будням · 09:00", "order does not matter");
  assert.equal(describeSchedule(weekly([0, 1, 2, 3, 4, 5, 6], "09:00")), "Каждый день · 09:00");
  assert.equal(describeSchedule(weekly([2, 0, 4], "10:30")), "Пн, Ср, Пт · 10:30");
  assert.equal(describeSchedule(weekly([0, 1, 2, 3, 4, 5], "09:00")), "Пн, Вт, Ср, Чт, Пт, Сб · 09:00");
  assert.equal(describeSchedule(interval(30)), "Каждые 30 мин");
  assert.equal(describeSchedule(interval(45)), "Каждые 45 мин");
  assert.equal(describeSchedule(interval(120)), "Каждые 2 ч");
  assert.equal(describeSchedule(interval(2880)), "Каждые 2 дн");
  assert.equal(describeSchedule(interval(1440)), "Каждые 1 дн");
  assert.equal(describeSchedule({ kind: "cron", expr: "0 9 * * 1-5" }), "0 9 * * 1-5");
});

/* ── text ── */

test("plainText: strips headings, emphasis, code fences, links and list markers", () => {
  const md = [
    "# Заголовок ответа",
    "",
    "Это **жирный**, *курсив*, ~~зачёркнутый~~ и `строка кода`.",
    "",
    "- первый пункт",
    "- второй пункт",
    "1. нумерованный",
    "",
    "```ts",
    "const greet = (name: string) => `Привет, ${name}!`;",
    "console.log(greet(\"мир\"));",
    "```",
    "",
    "Смотри [документацию](https://example.com/docs) и ![картинку](a.png).",
    "> цитата",
    "",
    "| Колонка | Значение |",
    "|---|---|",
    "| Модель | mock-1 |",
  ].join("\n");
  assert.equal(
    plainText(md),
    "Заголовок ответа Это жирный, курсив, зачёркнутый и строка кода. первый пункт второй пункт нумерованный [код] Смотри документацию и . цитата",
  );
});

test("plainText: empty, whitespace-only and plain input", () => {
  assert.equal(plainText(""), "");
  assert.equal(plainText("   \n\n  "), "");
  assert.equal(plainText("Просто текст.\nВторая строка."), "Просто текст. Вторая строка.");
  assert.equal(plainText("```js\nconst a = 1;\n```"), "[код]");
});

test("estimateTokens: empty text is zero; Cyrillic costs more than Latin of the same length", () => {
  assert.equal(estimateTokens(""), 0);
  const cyrillic = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя"; // 33 letters
  const latin = "abcdefghijklmnopqrstuvwxyzabcdefg"; // 33 characters
  assert.equal(cyrillic.length, latin.length);
  const cyr = estimateTokens(cyrillic);
  const lat = estimateTokens(latin);
  assert.ok(lat > 0);
  assert.ok(cyr > lat, `cyrillic ${cyr} should cost more than latin ${lat}`);
  // longer text never gets cheaper
  assert.ok(estimateTokens(cyrillic + cyrillic) > cyr);
  // whitespace carries no per-word cost, only the small per-character one
  assert.equal(estimateTokens("     "), 1);
  assert.ok(estimateTokens("     ") < estimateTokens("abcde"));
  assert.equal(estimateTokens("a".repeat(1000)), Math.ceil(1000 * 0.27 + 1000 * 0.04));
});

/* ── formatting ── */

test("fmtDuration: milliseconds, fractional and whole seconds, minutes", () => {
  assert.equal(fmtDuration(0), "0 мс");
  assert.equal(fmtDuration(500), "500 мс");
  assert.equal(fmtDuration(999), "999 мс");
  assert.equal(fmtDuration(1500), "1,5 с");
  assert.equal(fmtDuration(5000), "5,0 с");
  assert.equal(fmtDuration(9999), "10,0 с");
  assert.equal(fmtDuration(10_000), "10 с");
  assert.equal(fmtDuration(59_000), "59 с");
  assert.equal(fmtDuration(61_000), "1 мин 1 с");
  assert.equal(fmtDuration(120_000), "2 мин");
  assert.equal(fmtDuration(125_000), "2 мин 5 с");
});

test("dayLabel: today, yesterday, this year, another year", () => {
  const now = at(2026, 12, 5, 15, 0);
  assert.equal(dayLabel(now, now), "Сегодня");
  assert.equal(dayLabel(at(2026, 12, 4, 9, 0), now), "Вчера");
  assert.equal(dayLabel(at(2026, 12, 1, 12, 0), now), "1 дек.");
  assert.equal(dayLabel(at(2025, 12, 1, 12, 0), now), "1 дек. 2025");
});

test("fmtRelative: now, minutes, hours today, yesterday, older", () => {
  const now = at(2026, 12, 5, 15, 0);
  assert.equal(fmtRelative(now, now), "сейчас");
  assert.equal(fmtRelative(now - 30_000, now), "сейчас");
  assert.equal(fmtRelative(now - 5 * 60_000, now), "5 мин");
  assert.equal(fmtRelative(now - 59 * 60_000, now), "59 мин");
  assert.equal(fmtRelative(now - 2 * 3_600_000, now), "2 ч");
  // late yesterday evening is still "Вчера", never "N ч"
  assert.equal(fmtRelative(at(2026, 12, 4, 22, 30), at(2026, 12, 5, 0, 30)), "Вчера");
  assert.equal(fmtRelative(at(2026, 12, 4, 9, 0), now), "Вчера");
  assert.equal(fmtRelative(at(2026, 12, 1, 12, 0), now), "1 дек.");
  // a clock from the future is clamped to "сейчас"
  assert.equal(fmtRelative(now + 60_000, now), "сейчас");
});

test("isoWeekday: Monday = 0 … Sunday = 6", () => {
  assert.equal(isoWeekday(new Date(at(2026, 12, 7))), 0);
  assert.equal(isoWeekday(new Date(at(2026, 12, 6))), 6);
});
