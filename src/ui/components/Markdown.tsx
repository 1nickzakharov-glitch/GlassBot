// Markdown rendering: marked tokens become VNodes (raw HTML is never injected),
// each top-level block is memoized by its source so streaming only re-renders the block that grows.
import { Fragment, h } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { marked, type Token } from "marked";
import type { ComponentChild, VNode } from "preact";
import { Icon } from "./Icon.tsx";
import { IconButton } from "./primitives.tsx";
import { copyText } from "../lib/clipboard.ts";
import { memo } from "../lib/memo.ts";
import { t } from "../lib/i18n.ts";

marked.use({ gfm: true, breaks: true });

/** The few token fields the renderer reads; marked's own union is far wider than needed here. */
interface Tok {
  type: string;
  raw: string;
  text?: string;
  tokens?: Token[];
  depth?: number;
  href?: string;
  title?: string;
  lang?: string;
  ordered?: boolean;
  start?: number | "";
  items?: Tok[];
  checked?: boolean;
  task?: boolean;
  align?: string | null;
  header?: Tok[];
  rows?: Tok[][];
}

const tok = (x: Token | unknown): Tok => x as Tok;

/* ── text helpers ── */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** marked keeps a few entities escaped because it targets HTML; VNodes want the characters. */
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole: string, body: string): string => {
    if (body[0] !== "#") return NAMED[body.toLowerCase()] ?? whole;
    const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code! > 0 && code! <= 0x10ffff ? String.fromCodePoint(code!) : whole;
  });
}

function safeHref(href: string): boolean {
  return /^(https?:|mailto:|tel:)/i.test(href) || /^\.{0,2}\//.test(href);
}

const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;

/* ── inline ── */

function inlineChildren(tokens: Token[] | undefined, fallback?: string): ComponentChild[] {
  if (!tokens) return fallback === undefined ? [] : [decode(fallback)];
  return tokens.map((child, i) => <Fragment key={i}>{inline(child)}</Fragment>);
}

function inline(child: Token): ComponentChild {
  const c = tok(child);
  switch (c.type) {
    case "strong":
      return <strong>{inlineChildren(c.tokens)}</strong>;
    case "em":
      return <em>{inlineChildren(c.tokens)}</em>;
    case "del":
      return <del>{inlineChildren(c.tokens)}</del>;
    case "codespan":
      return <code class="md-code">{decode(c.text ?? "")}</code>;
    case "br":
      return <br />;
    case "escape":
      return c.text ?? "";
    case "link": {
      const href = c.href ?? "";
      if (!safeHref(href)) return c.raw;
      return (
        <a href={href} title={c.title ?? undefined} {...EXTERNAL}>
          {inlineChildren(c.tokens, c.text)}
        </a>
      );
    }
    case "image":
      return <MarkdownImage href={c.href ?? ""} alt={c.text ?? ""} />;
    case "text":
      return c.tokens && c.tokens.length ? inlineChildren(c.tokens) : decode(c.text ?? "");
    case "html":
      return c.raw;
    default:
      return c.tokens ? inlineChildren(c.tokens) : c.raw;
  }
}

/* ── blocks ── */

function blocks(children: Token[] | undefined): VNode[] {
  return (children ?? []).map((child, i) => <Fragment key={i}>{block(child, i)}</Fragment>);
}

function block(child: Token, key: number): VNode | null {
  const c = tok(child);
  switch (c.type) {
    case "space":
    case "def":
    case "checkbox":
      return null;
    case "paragraph":
    case "text":
      return <p key={key}>{inlineChildren(c.tokens, c.text)}</p>;
    case "heading": {
      const depth = Math.min(Math.max(c.depth ?? 1, 1), 6);
      return h(depth === 1 ? "h3" : depth === 2 ? "h4" : "h5", { key, class: `md-h md-h${depth}` }, inlineChildren(c.tokens, c.text)) as VNode;
    }
    case "code":
      return <CodeBlock key={key} lang={c.lang} code={c.text ?? ""} />;
    case "blockquote":
      return <blockquote key={key}>{blocks(c.tokens)}</blockquote>;
    case "list": {
      const items = (c.items ?? []).map((item, i) => (
        <li key={i} class={item.task ? "md-task" : undefined}>
          {item.task ? (
            <span class={`md-check${item.checked ? " is-checked" : ""}`} aria-hidden="true">
              {item.checked ? <Icon name="check" size={11} stroke={2.6} /> : null}
            </span>
          ) : null}
          {(item.tokens ?? []).map((grand, j) =>
            grand.type === "text" ? <Fragment key={j}>{inlineChildren(grand.tokens, grand.text)}</Fragment> : <Fragment key={j}>{block(grand, j)}</Fragment>,
          )}
        </li>
      ));
      if (c.ordered) {
        return (
          <ol key={key} start={typeof c.start === "number" ? c.start : undefined}>
            {items}
          </ol>
        );
      }
      return <ul key={key}>{items}</ul>;
    }
    case "table": {
      const cell = (info: Tok | undefined, Tag: "th" | "td", i: number): VNode => (
        <Tag key={i} style={info?.align ? { textAlign: info.align as "left" | "center" | "right" } : undefined}>
          {inlineChildren(info?.tokens, info?.text)}
        </Tag>
      );
      return (
        <div key={key} class="md-table-wrap">
          <table class="md-table">
            <thead>
              <tr>{(c.header ?? []).map((info, i) => cell(info, "th", i))}</tr>
            </thead>
            <tbody>
              {(c.rows ?? []).map((row, r) => <tr key={r}>{row.map((info, i) => cell(info, "td", i))}</tr>)}
            </tbody>
          </table>
        </div>
      );
    }
    case "hr":
      return <hr key={key} class="md-hr" />;
    case "html":
      return <pre key={key} class="md-raw">{c.text ?? c.raw}</pre>;
    default:
      return c.tokens ? <div key={key}>{blocks(c.tokens)}</div> : <p key={key}>{c.raw}</p>;
  }
}

const Block = memo(({ token }: { token: Token }) => block(token, 0), (a, b) => (a.token as Tok).type === (b.token as Tok).type && (a.token as Tok).raw === (b.token as Tok).raw);

/* ── pieces with state ── */

export function CodeBlock({ lang, code }: { lang?: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [highlighter, setHighlighter] = useState<typeof import("../lib/highlight.ts") | null>(null);
  useEffect(() => {
    if (!lang || code.length > 20_000 || highlighter) return;
    let current = true;
    void import("../lib/highlight.ts").then((mod) => {
      if (current) setHighlighter(mod);
    }).catch(() => { /* plain text remains readable */ });
    return () => { current = false; };
  }, [lang, code.length > 20_000, highlighter]);
  const html = useMemo(() => code.length <= 20_000 ? highlighter?.highlight(code, lang ?? "") : null, [highlighter, code, lang]);
  const label = (lang ?? "").trim().split(/\s+/)[0] || "";

  const copy = (): void => {
    void copyText(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };

  return (
    <div class="codeblock">
      <div class="codeblock-bar">
        <span class="codeblock-lang">{label}</span>
        <IconButton
          icon={copied ? "check" : "copy"}
          size={26}
          iconSize={14}
          label={copied ? t("Copied", "Скопировано") : t("Copy code", "Копировать код")}
          onClick={copy}
        />
      </div>
      <pre class="codeblock-pre">
        {html ? <code class="codeblock-code" dangerouslySetInnerHTML={{ __html: html }} /> : <code class="codeblock-code">{code}</code>}
      </pre>
    </div>
  );
}

/** Remote images never load on their own: the card opens them in the browser on request. */
function MarkdownImage({ href, alt }: { href: string; alt: string }) {
  const local = /^(data:image\/|blob:|\/(?!\/))/i.test(href);
  if (local) return <img class="md-img" src={href} alt={alt} loading="lazy" />;
  let host = "";
  try {
    host = new URL(href, location.href).host;
  } catch {
    host = "";
  }
  const openable = /^https?:/i.test(href);
  return (
    <span class="md-img-card" role="img" aria-label={alt}>
      <span class="md-img-icon">
        <Icon name="image" size={17} />
      </span>
      <span class="u-grow u-truncate">{alt || host || href}</span>
      {host && host !== alt ? <span class="u-caption u-truncate">{host}</span> : null}
      {openable ? (
        <IconButton
          icon="external-link"
          size={28}
          iconSize={14}
          label={t("Open in browser", "Открыть в браузере")}
          onClick={(e) => {
            e.preventDefault();
            window.open(href, "_blank", "noopener,noreferrer");
          }}
        />
      ) : null}
    </span>
  );
}

/* ── entry point ── */

export function Markdown({ text, class: cls }: { text: string; class?: string }) {
  const tokens = useMemo(() => marked.lexer(text), [text]);
  return (
    <div class={`md${cls ? ` ${cls}` : ""}`}>
      {tokens.map((token, i) => (
        <Block key={i} token={token} />
      ))}
    </div>
  );
}
