// Usage ledger: tokens and spend per day, stored locally in <data>/usage.json.
import { join } from "node:path";
import { emit } from "../bus.ts";
import { dataDir } from "../paths.ts";
import { readJsonSync, writeJsonSync } from "../store/json.ts";

export interface DayUsage {
  input: number;
  output: number;
  runs: number;
  costUsd: number;
}

interface Ledger {
  days: Record<string, DayUsage>;
}

let ledger: Ledger = { days: {} };

function dayKey(ts = Date.now()): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function loadLedger(): void {
  const raw = readJsonSync<Partial<Ledger>>(join(dataDir(), "usage.json"), {});
  ledger = { days: raw.days && typeof raw.days === "object" ? raw.days : {} };
}

export function record(usage: { input: number; output: number; costUsd: number }): void {
  const k = dayKey();
  const day = (ledger.days[k] ??= { input: 0, output: 0, runs: 0, costUsd: 0 });
  day.input += usage.input;
  day.output += usage.output;
  day.runs += 1;
  day.costUsd += usage.costUsd;
  // keep one year
  const keys = Object.keys(ledger.days).sort();
  while (keys.length > 400) delete ledger.days[keys.shift()!];
  writeJsonSync(join(dataDir(), "usage.json"), ledger);
  emit({ type: "usage", usage: snapshot() });
}

export function snapshot(now = Date.now()): { today: number; month: number; inputTokens: number; outputTokens: number; runs: number } {
  const prefix = dayKey(now).slice(0, 7);
  const today = ledger.days[dayKey(now)];
  let month = 0;
  let input = 0;
  let output = 0;
  let runs = 0;
  for (const [k, d] of Object.entries(ledger.days)) {
    if (!k.startsWith(prefix)) continue;
    month += d.costUsd;
    input += d.input;
    output += d.output;
    runs += d.runs;
  }
  return { today: today?.costUsd ?? 0, month, inputTokens: input, outputTokens: output, runs };
}
