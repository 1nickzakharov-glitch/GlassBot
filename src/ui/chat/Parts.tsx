// Everything a message can contain besides prose: reasoning, tool runs, permission cards, files, artifacts, proposals.
import { useState } from "preact/hooks";
import type { ComponentChild, VNode } from "preact";
import type { Attachment, Part } from "../../shared/types.ts";
import { Icon, type IconLike } from "../components/Icon.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { Button } from "../components/primitives.tsx";
import { decideApproval } from "../state/store.ts";
import { t } from "../lib/i18n.ts";
import { bytes } from "../lib/format.ts";

type ToolPart = Extract<Part, { type: "tool" }>;
type ApprovalPart = Extract<Part, { type: "approval" }>;
type ArtifactPart = Extract<Part, { type: "artifact" }>;
type ProposalPart = Extract<Part, { type: "proposal" }>;

const TOOL_ICONS: Array<[RegExp, IconLike]> = [
  [/bash|shell|exec|command|terminal|run/i, "terminal"],
  [/write|edit|patch|create_file|save/i, "pencil"],
  [/read|file|directory|folder|list|search_files/i, "folder"],
  [/web|fetch|search|browse|http|url|google/i, "globe"],
  [/browser|click|navigate|screenshot|page/i, "panel-right"],
];

function toolIcon(name: string): IconLike {
  return TOOL_ICONS.find(([re]) => re.test(name))?.[1] ?? "wrench";
}

/** Collapsible region: the grid-rows trick animates height without measuring. */
function Fold({ open, children }: { open: boolean; children: ComponentChild }) {
  return (
    <div class={`fold${open ? " is-open" : ""}`} aria-hidden={!open}>
      <div class="fold-inner">{children}</div>
    </div>
  );
}

function ArgsBlock({ value }: { value: unknown }) {
  const [more, setMore] = useState(false);
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  const clipped = !more && text.length > 1200;
  return (
    <div class="args">
      <pre class="args-pre">{clipped ? text.slice(0, 1200) : text}</pre>
      {text.length > 1200 ? (
        <button type="button" class="link-btn" onClick={() => setMore(!more)}>
          {more ? t("Show less", "Свернуть") : t("Show more", "Показать полностью")}
        </button>
      ) : null}
    </div>
  );
}

/* ── reasoning ── */

function ReasoningBlock({ text, live }: { text: string; live: boolean }) {
  // expanded while the model thinks, collapsed when done — unless the user decided otherwise
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? live;
  return (
    <div class={`reasoning${open ? " is-open" : ""}${live ? " is-live" : ""}`}>
      <button type="button" class="reasoning-head" aria-expanded={open} onClick={() => setManual(!open)}>
        <Icon name="brain" size={14} />
        <span class={live ? "shimmer" : undefined}>{live ? t("Thinking", "Думает") : t("Reasoning", "Рассуждения")}</span>
        <Icon name="chevron-down" size={13} class="fold-chev" />
      </button>
      <Fold open={open}>
        <div class="reasoning-body">{text}</div>
      </Fold>
    </div>
  );
}

/* ── tools ── */

function ToolRow({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const running = part.status === "running";
  const icon: IconLike = running ? "loader-circle" : part.status === "error" ? "circle-alert" : part.status === "denied" ? "circle-x" : "check";
  const hasDetail = part.args !== undefined || !!part.result;
  return (
    <div class={`tool is-${part.status}${open ? " is-open" : ""}`}>
      <button type="button" class="tool-head" aria-expanded={open} disabled={!hasDetail} onClick={() => setOpen(!open)}>
        <span class="tool-state">
          <Icon name={icon} size={13} class={running ? "spin" : undefined} />
        </span>
        <span class="tool-title u-truncate">{part.summary || part.name}</span>
        {hasDetail ? <Icon name={toolIcon(part.name)} size={13} class="tool-kind" /> : null}
      </button>
      <Fold open={open && hasDetail}>
        <div class="tool-detail">
          {part.args !== undefined ? <ArgsBlock value={part.args} /> : null}
          {part.result ? <pre class="args-pre args-result">{part.result.slice(0, 6000)}</pre> : null}
        </div>
      </Fold>
    </div>
  );
}

/* ── approvals ── */

function ApprovalCard({ part }: { part: ApprovalPart }) {
  const pending = part.state === "pending";
  const [busy, setBusy] = useState(false);
  const decide = (behavior: "allow" | "deny"): void => {
    setBusy(true);
    void decideApproval(part.id, behavior).finally(() => setBusy(false));
  };
  return (
    <div class={`approval is-${part.state}${pending ? " is-pending" : ""}`}>
      <div class="approval-main">
        <span class="approval-icon">
          <Icon name={toolIcon(part.tool)} size={15} />
        </span>
        <div class="u-grow">
          <div class="approval-title">{part.title}</div>
          <div class="approval-tool">{part.tool}</div>
          {part.detail ? <div class="approval-detail">{part.detail}</div> : null}
        </div>
      </div>
      {part.args !== undefined ? <ArgsBlock value={part.args} /> : null}
      {pending ? (
        <div class="approval-actions">
          <Button disabled={busy} size="sm" variant="danger" onClick={() => decide("deny")}>
            {t("Deny", "Отклонить")}
          </Button>
          <span class="u-grow" />
          <Button disabled={busy} size="sm" variant="primary" onClick={() => decide("allow")}>
            {t("Allow once", "Разрешить один раз")}
          </Button>
        </div>
      ) : (
        <div class="approval-state">
          <Icon name={part.state === "allowed" ? "check" : "circle-x"} size={13} />
          <span>
                          {part.state === "allowed"
                ? part.scope === "always" ? t("Allowed always", "Разрешено навсегда") : t("Allowed", "Разрешено")
                : part.decidedBy === "timeout" || part.state === "expired" ? t("Expired — nobody answered in time", "Истекло — никто не ответил вовремя")
                : part.decidedBy === "system" ? t("Stopped", "Остановлено")
                : t("Denied", "Отклонено")}
          </span>
        </div>
      )}
    </div>
  );
}

/* ── files ── */

export function AttachmentList({ items }: { items: Attachment[] }) {
  if (!items.length) return null;
  return (
    <div class={`attachments${items.some((a) => a.kind === "image") ? " has-images" : ""}`}>
      {items.map((a, i) =>
        a.kind === "image" && a.url ? (
          <button key={i} type="button" class="attach-image" aria-label={a.name} onClick={() => window.open(a.url, "_blank", "noopener")}>
            <img src={a.url} alt={a.name} />
          </button>
        ) : (
          <span key={i} class="attach-file" data-tip={`${bytes(a.size)}`}>
            <Icon name={a.name.endsWith(".csv") || a.name.endsWith(".tsv") ? "table" : /\.(json|ts|js|py|sh|rs|go|css|html)$/.test(a.name) ? "file-code" : "file-text"} size={15} />
            <span class="u-truncate">{a.name}</span>
            <span class="u-faint u-caption">{bytes(a.size)}</span>
          </span>
        ),
      )}
    </div>
  );
}

/* ── artifacts ── */

function ArtifactCard({ part, onPreview }: { part: ArtifactPart; onPreview: (part: ArtifactPart) => void }) {
  return (
    <div class="artifact">
      <span class="artifact-icon">
        <Icon name={part.kind === "html" ? "presentation" : "file-text"} size={17} />
      </span>
      <div class="u-grow">
        <div class="artifact-title u-truncate">{part.title}</div>
        <div class="u-caption">{part.kind === "html" ? t("Interactive page", "Интерактивная страница") : t("Document", "Документ")}</div>
      </div>
      <Button size="sm" variant="primary" icon={part.kind === "html" ? "play" : "book-open"} onClick={() => onPreview(part)}>
        {part.kind === "html" ? t("Preview", "Открыть") : t("Read", "Читать")}
      </Button>
    </div>
  );
}

/* ── proposals ── */

function ProposalCard({ part, onChoose }: { part: ProposalPart; onChoose?: (label: string) => void }) {
  const [chosen, setChosen] = useState<string | undefined>(part.chosen);
  return (
    <div class={`proposal${chosen ? " is-done" : ""}`}>
      <div class="proposal-title">{part.title}</div>
      {part.body ? <Markdown text={part.body} class="proposal-body" /> : null}
      {part.items?.length ? (
        <ol class="proposal-items">
          {part.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ol>
      ) : null}
      {part.actions.length && !chosen ? (
        <div class="proposal-actions">
          {part.actions.map((action) => (
            <Button
              key={action.id}
              size="sm"
              variant={action.style === "primary" ? "primary" : action.style === "danger" ? "danger" : "secondary"}
              disabled={!onChoose}
              onClick={() => {
                setChosen(action.id);
                onChoose?.(action.label);
              }}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ── all parts of a message ── */

export function MessageParts({ parts, streaming, onPreview, onChoose }: { parts: Part[]; streaming: boolean; onPreview: (part: ArtifactPart) => void; onChoose?: (label: string) => void }) {
  let tail = -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]!;
    if ((p.type === "text" && p.text) || p.type === "reasoning" || p.type === "tool" || p.type === "approval" || p.type === "artifact" || p.type === "proposal") {
      tail = i;
      break;
    }
  }
  const nodes: VNode[] = [];
  parts.forEach((part, i) => {
    const isTail = i === tail;
    switch (part.type) {
      case "reasoning":
        if (part.text) nodes.push(<ReasoningBlock key={i} text={part.text} live={streaming && isTail} />);
        break;
      case "text":
        if (part.text) nodes.push(<div key={i} class={`msg-text${streaming && isTail ? " is-streaming" : ""}`}><Markdown text={part.text} /></div>);
        break;
      case "tool":
        nodes.push(<ToolRow key={i} part={part} />);
        break;
      case "approval":
        nodes.push(<ApprovalCard key={i} part={part} />);
        break;
      case "attachments":
        nodes.push(<AttachmentList key={i} items={part.items} />);
        break;
      case "artifact":
        nodes.push(<ArtifactCard key={i} part={part} onPreview={onPreview} />);
        break;
      case "proposal":
        nodes.push(<ProposalCard key={i} part={part} onChoose={onChoose} />);
        break;
    }
  });
  return <>{nodes}</>;
}
