// Text files can be sent to every supported provider.
import type { Attachment } from "../../shared/types.ts";
import { MAX_ATTACHMENT_TEXT } from "../../shared/util.ts";
import { t } from "./i18n.ts";

const TEXT_EXT = new Set([
  "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "log", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "env",
  "html", "htm", "css", "scss", "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "py", "rb", "go", "rs", "java", "kt", "kts",
  "swift", "c", "h", "cpp", "hpp", "cs", "sh", "bash", "zsh", "sql", "graphql", "svg", "tex",
]);
const TEXT_TYPES = ["application/json", "application/xml", "application/yaml", "application/x-yaml", "application/javascript", "application/typescript", "application/x-sh", "application/toml"];
const ext = (name: string): string => name.split(".").pop()?.toLowerCase() ?? "";

export function isText(file: File): boolean {
  return file.type.startsWith("text/") || TEXT_TYPES.includes(file.type) || TEXT_EXT.has(ext(file.name));
}

export function acceptPattern(): string {
  return ["text/*", ...TEXT_TYPES, ...[...TEXT_EXT].map((e) => `.${e}`)].join(",");
}

export interface ReadResult {
  attachments: Attachment[];
  /** names of files that could not be attached */
  skipped: string[];
}

export async function readAttachments(files: File[]): Promise<ReadResult> {
  const attachments: Attachment[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    try {
      if (attachments.length >= 8 || !isText(file) || file.size > MAX_ATTACHMENT_TEXT * 4) {
        skipped.push(file.name);
        continue;
      }
      const text = await file.text();
      if (!text.trim() || text.length > MAX_ATTACHMENT_TEXT || text.includes("\0")) {
        skipped.push(file.name);
        continue;
      }
      attachments.push({ name: file.name.slice(0, 160), size: file.size, kind: "file", text });
    } catch {
      skipped.push(file.name);
    }
  }
  return { attachments, skipped };
}

export function skippedMessage(names: string[]): string | null {
  if (!names.length) return null;
  const list = names.slice(0, 3).join(", ");
  return t(`${list} can't be attached (text files up to 40,000 characters)`, `${list} не удалось прикрепить (текстовые файлы до 40 000 символов)`);
}
