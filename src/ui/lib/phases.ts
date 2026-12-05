// Localized run phases (the daemon only sends codes).
import type { PhaseCode } from "../../shared/types.ts";
import { t } from "./i18n.ts";

const PHASES: Record<PhaseCode, [string, string]> = {
  thinking: ["Thinking", "Думает"],
  reasoning: ["Reasoning", "Размышляет"],
  routing: ["Choosing who answers", "Выбирает, кто ответит"],
  working: ["Working", "Работает"],
  writing: ["Writing the answer", "Пишет ответ"],
  reading: ["Reading files", "Читает файлы"],
  editing: ["Editing files", "Меняет файлы"],
  running: ["Running a command", "Выполняет команду"],
  searching: ["Searching the web", "Ищет в интернете"],
  "awaiting-approval": ["Waiting for your permission", "Ждёт разрешения"],
  context: ["Reading the context", "Читает контекст"],
};

export function phaseText(code: PhaseCode | undefined): string {
  const pair = code ? PHASES[code] : undefined;
  return t(pair?.[0] ?? "Thinking", pair?.[1] ?? "Думает");
}

export const PHASE_ICON: Partial<Record<PhaseCode, string>> = {
  thinking: "brain",
  reasoning: "brain",
  searching: "globe",
  running: "terminal",
  reading: "folder",
  editing: "pencil",
  "awaiting-approval": "shield",
};
