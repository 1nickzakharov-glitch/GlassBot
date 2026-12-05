// Bundled skills carry English data (the model reads them); their names in the UI follow the interface language.
import type { Skill } from "../../shared/types.ts";
import type { IconLike } from "../components/Icon.tsx";
import { t } from "./i18n.ts";

interface BuiltinLabel {
  icon: IconLike;
  /** [English, Russian] */
  name: [string, string];
  description: [string, string];
}

const BUILTIN: Record<string, BuiltinLabel> = {
  "web-research": {
    icon: "globe",
    name: ["Web research", "Веб-исследование"],
    description: ["Searches the web, verifies sources and writes a summary with links.", "Ищет в интернете, проверяет источники и оформляет выжимку со ссылками."],
  },
  writing: {
    icon: "pen-line",
    name: ["Writing & editing", "Тексты и редактура"],
    description: ["Writes and edits texts vividly and to the point, keeping the author's voice.", "Пишет и правит тексты живо и по делу, сохраняя голос автора."],
  },
  "code-work": {
    icon: "code",
    name: ["Working with code", "Работа с кодом"],
    description: ["Reads the project, changes files carefully and explains decisions.", "Читает проект, меняет файлы аккуратно и объясняет решения."],
  },
  summarize: {
    icon: "list-checks",
    name: ["Summaries", "Конспекты"],
    description: ["Turns the long into the short: key points, decisions, next steps.", "Сжимает длинное в короткое: тезисы, решения, следующие шаги."],
  },
  brainstorm: {
    icon: "lightbulb",
    name: ["Ideas & options", "Идеи и варианты"],
    description: ["Generates genuinely different options, not the first idea that comes to mind.", "Генерирует разнообразные варианты, а не первый пришедший в голову."],
  },
  "data-analysis": {
    icon: "chart-column",
    name: ["Data analysis", "Анализ данных"],
    description: ["Tables, CSV and numbers: computes, compares, finds anomalies.", "Таблицы, CSV и числа: считает, сравнивает, находит аномалии."],
  },
};

/** Name, description and icon of a skill in the current language (custom skills keep what their author wrote). */
export function skillLabel(skill: Pick<Skill, "id" | "name" | "description" | "icon" | "source">): { name: string; description: string; icon: IconLike } {
  const builtin = skill.source === "builtin" ? BUILTIN[skill.id] : undefined;
  if (!builtin) return { name: skill.name, description: skill.description, icon: skill.icon ?? "sparkles" };
  return { name: t(...builtin.name), description: t(...builtin.description), icon: builtin.icon };
}
