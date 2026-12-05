// Skills: reusable instructions (SKILL.md) that can be attached to agents. Bundled ones + user folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Skill } from "../../shared/types.ts";
import { emit } from "../bus.ts";
import { paths } from "../paths.ts";

const MAX_BODY = 20_000;

// Instructions for the model are written in English (models follow them best) and always ask
// for the answer in the user's language; the names shown in the UI are localized on the UI side.
const BUNDLED: Skill[] = [
  {
    id: "web-research",
    name: "Web research",
    description: "Searches the web, verifies sources and writes a summary with links.",
    source: "builtin",
    installed: true,
    icon: "globe",
    body: "When a fresh fact is needed, search first and conclude after. Give a source (name + link) for every key fact. Separate what is confirmed from what is assumed. Result: a 2–3 sentence conclusion → facts as a list → sources.",
  },
  {
    id: "writing",
    name: "Writing & editing",
    description: "Writes and edits texts vividly and to the point, keeping the author's voice.",
    source: "builtin",
    installed: true,
    icon: "pen-line",
    body: "Write clearly: short sentences, active voice, no clichés or officialese. Keep the author's tone and voice. For important texts offer 2–3 variants. Explain edits in one line: what changed and why.",
  },
  {
    id: "code-work",
    name: "Working with code",
    description: "Reads the project, changes files carefully and explains decisions.",
    source: "builtin",
    installed: true,
    icon: "code",
    body: "Read before you change: study the project layout and neighbouring files. Make minimal, targeted edits without needless renames. Ask for permission before deleting files, installing packages or running commands outside the workspace. When done, list the changed files and how to verify the result.",
  },
  {
    id: "summarize",
    name: "Summaries",
    description: "Turns the long into the short: key points, decisions, next steps.",
    source: "builtin",
    installed: true,
    icon: "list-checks",
    body: "For long material return: 3–5 key points, decisions (if any), open questions and next steps. Do not retell everything — keep only what is needed to act.",
  },
  {
    id: "brainstorm",
    name: "Ideas & options",
    description: "Generates genuinely different options, not the first idea that comes to mind.",
    source: "builtin",
    installed: true,
    icon: "lightbulb",
    body: "Give 5–7 clearly different options: among them one bold, one cheap and one non-obvious. For each, one line on why and the main risk. Finish by picking your favourite and explaining why.",
  },
  {
    id: "data-analysis",
    name: "Data analysis",
    description: "Tables, CSV and numbers: computes, compares, finds anomalies.",
    source: "builtin",
    installed: true,
    icon: "chart-column",
    body: "With tables, first describe the data layout and quality (gaps, duplicates), then compute. Support every number with how it was calculated. Name anomalies and outliers explicitly. Present results as a table and conclusions as a list.",
  },
];

let userSkills: Skill[] = [];

function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return { meta, body: (m[2] ?? "").trim() };
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "skill";
}

function toSkill(text: string): Skill | null {
  const { meta, body } = parseFrontmatter(text);
  const name = (meta.name ?? meta.title ?? "").trim().slice(0, 60);
  if (!name) return null;
  return {
    id: slug(name),
    name,
    description: (meta.description ?? "").slice(0, 240),
    source: "custom",
    installed: true,
    version: meta.version?.slice(0, 30),
    author: meta.author?.slice(0, 60),
    icon: meta.icon?.slice(0, 40),
    body: body.slice(0, MAX_BODY),
  };
}

export function loadSkills(): void {
  const dir = paths.skills();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  userSkills = [];
  for (const id of readdirSync(dir).sort()) {
    const file = join(dir, id, "SKILL.md");
    if (!existsSync(file)) continue;
    try {
      const skill = toSkill(readFileSync(file, "utf8"));
      if (skill) userSkills.push({ ...skill, id });
    } catch { /* unreadable skill: skip */ }
  }
}

export function listSkills(): Skill[] {
  return [...BUNDLED.map((b) => ({ ...b })), ...userSkills.map((s) => ({ ...s }))];
}

export function skillById(id: string): Skill | undefined {
  return BUNDLED.find((b) => b.id === id) ?? userSkills.find((s) => s.id === id);
}

/** Creates a user skill from SKILL.md text (frontmatter + body). */
export function createSkill(text: string): Skill {
  const skill = toSkill(text);
  if (!skill) throw new Error("В навыке не заполнено имя");
  if (BUNDLED.some((b) => b.id === skill.id)) throw new Error("Название совпадает со встроенным навыком");
  const dir = paths.skills();
  let id = skill.id;
  for (let i = 2; existsSync(join(dir, id)); i++) id = `${skill.id}-${i}`;
  mkdirSync(join(dir, id), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, id, "SKILL.md"), text.trim() + "\n", { mode: 0o600 });
  loadSkills();
  emit({ type: "skills.changed" });
  return { ...skill, id };
}

const SAFE_ID = /^[a-z0-9_-]{1,64}$/;

export function deleteSkill(id: string): void {
  if (!SAFE_ID.test(id) || BUNDLED.some((b) => b.id === id)) return;
  rmSync(join(paths.skills(), id), { recursive: true, force: true });
  loadSkills();
  emit({ type: "skills.changed" });
}

export function skillToMarkdown(meta: { name: string; description: string; icon?: string; author?: string }, body: string): string {
  const lines = ["---", `name: ${meta.name}`, `description: ${meta.description}`];
  if (meta.icon) lines.push(`icon: ${meta.icon}`);
  if (meta.author) lines.push(`author: ${meta.author}`);
  lines.push("---", "", body.trim());
  return lines.join("\n") + "\n";
}
