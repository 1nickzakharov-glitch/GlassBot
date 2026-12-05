// Claude Code as an engine: runs the UNMODIFIED `claude` binary the user signed into themselves.
// We never read or store their credentials (Anthropic's requirement for third-party apps).
// Wire format verified against @anthropic-ai/claude-agent-sdk 0.3.337 — see docs/providers.md.
import { uuid } from "../../shared/util.ts";
import type { Agent, ModelInfo, ProviderInfo } from "../../shared/types.ts";
import type { Provider, ProviderDef, ProviderEvent, ProviderResult, QuotaWindow, RunRequest } from "./types.ts";
import { CliSession, describeCliFailure, findBinary, runCli } from "./cli.ts";
import { lines, safeJson } from "./streams.ts";

type Line = Record<string, any>;

const MODELS: ModelInfo[] = [
  { id: "", label: "По умолчанию" },
  { id: "fable", label: "Fable" },
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
];

export class ClaudeCodeProvider implements Provider {
  readonly def: ProviderDef = {
    id: "claude-code",
    kind: "subscription",
    name: "Claude Code",
    vendor: "Anthropic · по вашей подписке",
    agentic: true,
    supportsTools: true,
    supportsReasoning: true,
    supportsWeb: true,
  };
  #info: ProviderInfo | null = null;
  #bin: string | null = null;
  quota: QuotaWindow[] | null = null;

  async detect(fresh = false): Promise<ProviderInfo> {
    if (!fresh && this.#info) return this.#info;
    this.#bin = findBinary("claude");
    const info: ProviderInfo = {
      id: this.def.id,
      kind: this.def.kind,
      name: this.def.name,
      vendor: this.def.vendor,
      status: "not-installed",
      models: MODELS,
      defaultModel: "",
      efforts: ["low", "medium", "high"],
      supportsTools: true,
      supportsReasoning: true,
      supportsWeb: true,
      agentic: true,
    };
    const done = (): ProviderInfo => (this.#info = info);
    if (!this.#bin) {
      info.detail = "Не установлен. Установите Claude Code и войдите в терминале командой claude.";
      return done();
    }
    const version = (await runCli(this.#bin, ["--version"])).stdout.trim().split(/\s+/)[0] ?? "";
    info.detail = version;
    const status = await runCli(this.#bin, ["auth", "status"]);
    let loggedIn = false;
    let method = "";
    let expires = "";
    try {
      const start = status.stdout.indexOf("{");
      const j = JSON.parse(status.stdout.slice(start)) as { loggedIn?: boolean; authMethod?: string; loginExpiresAt?: string };
      loggedIn = j.loggedIn === true;
      method = j.authMethod ?? "";
      expires = j.loginExpiresAt ?? "";
    } catch { /* not logged in / unexpected output */ }
    if (!loggedIn) {
      info.status = "needs-auth";
      info.detail = `Не выполнен вход${version ? ` · ${version}` : ""}. Откройте терминал, запустите claude и войдите с вашей подпиской.`;
      return done();
    }
    info.status = "ok";
    info.detail = method === "claude.ai" ? "Вход по подписке Claude · без платы за токены" : "Вход через провайдера API";
    if (version) info.detail += ` · ${version}`;
    if (expires) info.detail += ` · вход до ${expires.slice(0, 10)}`;
    return done();
  }

  async listModels(): Promise<ModelInfo[]> {
    return MODELS;
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    const info = await this.detect(true);
    return { ok: info.status === "ok", message: info.status === "ok" ? "Claude Code готов к работе" : (info.detail ?? "Claude Code недоступен") };
  }

  /** Agent permission matrix → CLI flags. "ask" relies on the control protocol (approval cards). */
  private permissionArgs(agent: Agent): string[] {
    const p = agent.permissions;
    const deny: string[] = [];
    const allow: string[] = [];
    if (p.files === "deny") deny.push("Read", "Grep", "Glob", "Edit", "Write", "NotebookEdit");
    if (p.exec === "deny") deny.push("Bash");
    if (p.browser === "deny") deny.push("WebFetch");
    if (p.web === "deny") deny.push("WebSearch");
    if (p.files === "allow") allow.push("Edit", "Write", "NotebookEdit");
    if (p.exec === "allow") allow.push("Bash");
    if (p.browser === "allow") allow.push("WebFetch");
    if (p.web === "allow") allow.push("WebSearch");
    const args: string[] = [];
    if (deny.length) args.push("--disallowedTools", deny.join(","));
    if (allow.length) args.push("--allowedTools", allow.join(","));
    if (p.browser === "deny") args.push("--no-chrome");
    return args;
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    const bin = this.#bin ?? findBinary("claude");
    if (!bin) return { finish: "error", error: { code: "not-installed", message: "Claude Code не установлен" } };

    const sessionId = req.engineSessionId || uuid();
    const args = [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--input-format", "stream-json",
      "--permission-prompt-tool", "stdio",
      "--include-partial-messages",
      "--strict-mcp-config",
      ...(req.engineSessionId ? ["--resume", sessionId] : ["--session-id", sessionId]),
      ...(req.model ? ["--model", req.model] : []),
      ...(req.effort !== "auto" ? ["--effort", req.effort] : []),
      ...this.permissionArgs(req.agent),
      ...(req.unattended ? ["--permission-prompts", "none"] : []),
      "--name", `GlassBot · ${req.agent.name}`.slice(0, 60),
    ];
    if (req.system) args.push("--append-system-prompt", req.system);

    const env: NodeJS.ProcessEnv = {
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const cli = new CliSession(bin, args, { cwd: req.cwd, env });
    const onAbort = (): void => cli.kill();
    req.signal.addEventListener("abort", onAbort, { once: true });

    const result: ProviderResult = { finish: "stop" };
    let sawResult = false;
    let sawPartialText = false;
    let text = "";
    let block: { type: string; id?: string; name?: string; json: string } | null = null;
    const toolNames = new Map<string, string>();

    const respond = (requestId: string, response: Record<string, unknown>): void => {
      cli.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } }));
    };

    try {
      for await (const line of lines(cli.stdout)) {
        if (req.signal.aborted) { result.finish = "aborted"; break; }
        const msg = safeJson(line) as Line | undefined;
        if (!msg || typeof msg !== "object") continue;
        const type = msg.type as string;

        if (type === "system" && msg.subtype === "init") {
          if (msg.session_id) result.engineSessionId = String(msg.session_id);
          continue;
        }
        if (type === "rate_limit_event") {
          const info = msg.rate_limit_info;
          if (info) {
            const percent = Number(info.utilization);
            const rawReset = Number(info.resetsAt);
            if (info.utilization != null && Number.isFinite(percent)) {
              const label = info.rateLimitType === "seven_day" ? "7 дней" : "5 часов";
              const resetMs = rawReset < 1e12 ? rawReset * 1000 : rawReset;
              const resetsAt = resetMs > 0 && resetMs < 8.64e15 ? new Date(resetMs).toISOString() : undefined;
              this.quota = [...(this.quota ?? []).filter((window) => window.label !== label), { label, usedPercent: Math.max(0, Math.min(100, percent * 100)), resetsAt }];
              yield { type: "quota", windows: this.quota };
            }
          }
          continue;
        }
        if (type === "control_request") {
          const request = msg.request ?? {};
          const requestId = String(msg.request_id ?? "");
          if (request.subtype === "initialize") {
            respond(requestId, { commands: [], hooks: {} });
            cli.write(JSON.stringify({ type: "user", session_id: "", message: { role: "user", content: [{ type: "text", text: req.prompt }] }, parent_tool_use_id: null }));
            continue;
          }
          if (request.subtype === "can_use_tool") {
            const rules = Array.isArray(request.permission_suggestions) ? (request.permission_suggestions as unknown[]) : [];
            yield {
              type: "approval-request",
              request: {
                id: requestId,
                tool: String(request.tool_name ?? "tool"),
                title: String(request.display_name || request.title || request.tool_name || "Действие"),
                description: request.description ? String(request.description) : undefined,
                args: request.input ?? {},
                hasSessionRule: rules.length > 0,
              },
              respond: (decision) => {
                if (decision.behavior === "allow") {
                  respond(requestId, {
                    behavior: "allow",
                    updatedInput: decision.updatedInput ?? request.input ?? {},
                    updatedPermissions: decision.scope === "always" ? [rules[0]].filter(Boolean) : [],
                    toolUseID: String(request.tool_use_id ?? ""),
                  });
                } else respond(requestId, { behavior: "deny", message: decision.message || "Пользователь отклонил", interrupt: false });
              },
            };
            continue;
          }
          cli.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: requestId, error: "Unsupported control request" } }));
          continue;
        }
        if (type === "stream_event") {
          const ev = msg.event ?? {};
          if (ev.type === "content_block_start") {
            const cb = ev.content_block ?? {};
            block = { type: cb.type, id: cb.id, name: cb.name, json: "" };
            if (cb.type === "tool_use") toolNames.set(String(cb.id), String(cb.name));
          } else if (ev.type === "content_block_delta") {
            const d = ev.delta ?? {};
            if (d.type === "text_delta" && typeof d.text === "string") {
              sawPartialText = true;
              text += d.text;
              yield { type: "text", text: d.text };
            } else if (d.type === "thinking_delta" && typeof d.thinking === "string") {
              yield { type: "reasoning", text: d.thinking };
            } else if (d.type === "input_json_delta" && block) {
              block.json += String(d.partial_json ?? "");
            }
          } else if (ev.type === "content_block_stop" && block?.type === "tool_use") {
            let argsOut: unknown = {};
            try { argsOut = JSON.parse(block.json || "{}"); } catch { argsOut = { _raw: block.json }; }
            yield { type: "tool-start", id: String(block.id), name: String(block.name), args: argsOut, summary: toolSummary(String(block.name), argsOut) };
            block = null;
          } else if (ev.type === "content_block_stop") block = null;
          continue;
        }
        if (type === "assistant") {
          const content: unknown[] = Array.isArray(msg.message?.content) ? msg.message.content : [];
          for (const b of content as Line[]) {
            if (b?.type === "tool_use") {
              toolNames.set(String(b.id), String(b.name));
              yield { type: "tool-start", id: String(b.id), name: String(b.name), args: b.input ?? {}, summary: toolSummary(String(b.name), b.input) };
            } else if (b?.type === "text" && !sawPartialText && typeof b.text === "string" && b.text) {
              text += b.text;
              yield { type: "text", text: b.text };
            }
          }
          const u = msg.message?.usage;
          if (u) {
            result.usage = { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0, cached: Number(u.cache_read_input_tokens) || undefined };
            yield { type: "usage", ...result.usage };
          }
          continue;
        }
        if (type === "user") {
          const content: unknown[] = Array.isArray(msg.message?.content) ? msg.message.content : [];
          for (const b of content as Line[]) {
            if (b?.type !== "tool_result") continue;
            yield { type: "tool-end", id: String(b.tool_use_id), name: toolNames.get(String(b.tool_use_id)) ?? "tool", result: flattenContent(b.content), status: b.is_error ? "error" : "done" };
          }
          continue;
        }
        if (type === "result") {
          sawResult = true;
          const u = msg.usage;
          if (u) result.usage = { input: Number(u.input_tokens) || 0, output: Number(u.output_tokens) || 0, cached: Number(u.cache_read_input_tokens) || undefined };
          result.costUsd = Number(msg.total_cost_usd) || 0;
          if (msg.subtype === "success") {
            result.finish = "stop";
          } else {
            result.finish = "error";
            const why = Array.isArray(msg.errors) && msg.errors.length ? String(msg.errors[0]) : String(msg.subtype);
            result.error = { code: String(msg.subtype ?? "error"), message: `Claude Code: ${why}` };
          }
          if (msg.session_id) result.engineSessionId = String(msg.session_id);
          break;
        }
      }
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      cli.kill();
    }
    if (result.finish === "aborted") return result;
    if (!sawResult) {
      if (req.signal.aborted) return { ...result, finish: "aborted" };
      const exit = await Promise.race([cli.exited, new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
      if (exit && exit.code !== 0) return { ...result, finish: "error", error: { code: "cli", message: describeCliFailure(cli.stderrTail, exit.code, exit.signal) } };
      if (!text) return { ...result, finish: "error", error: { code: "cli", message: describeCliFailure(cli.stderrTail, exit?.code ?? null, exit?.signal ?? null) } };
    }
    return result;
  }
}

function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && typeof (c as Line).text === "string" ? (c as Line).text : "")).filter(Boolean).join("\n");
  return content ? JSON.stringify(content) : "";
}

export function toolSummary(name: string, args: unknown): string {
  const a = args && typeof args === "object" ? (args as Line) : {};
  switch (name) {
    case "Bash": return String(a.command ?? "").slice(0, 120);
    case "Read": case "Edit": case "Write": case "NotebookEdit": return String(a.file_path ?? a.notebook_path ?? a.path ?? "");
    case "Grep": return String(a.pattern ?? "");
    case "Glob": return String(a.pattern ?? "");
    case "WebSearch": case "WebFetch": return String(a.query ?? a.url ?? "");
    case "Task": case "Agent": return String(a.description ?? "");
    default: return String(a.description ?? a.file_path ?? a.command ?? a.path ?? "").slice(0, 120);
  }
}
