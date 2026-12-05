// OpenAI Codex CLI as an engine. Uses the official `codex exec --json` surface with the user's own login.
// Wire format verified against @openai/codex-sdk 0.174.0 and the generated app-server schema — see docs/providers.md.
import type { ModelInfo, ProviderInfo } from "../../shared/types.ts";
import type { Provider, ProviderDef, ProviderEvent, ProviderResult, RunRequest } from "./types.ts";
import { CliSession, describeCliFailure, findBinary, runCli } from "./cli.ts";
import { lines, safeJson } from "./streams.ts";

type Line = Record<string, any>;

const MODELS: ModelInfo[] = [{ id: "", label: "По умолчанию" }];

export class CodexProvider implements Provider {
  readonly def: ProviderDef = {
    id: "codex",
    kind: "subscription",
    name: "Codex",
    vendor: "OpenAI · по вашей подписке ChatGPT",
    agentic: true,
    supportsTools: true,
    supportsReasoning: true,
    supportsWeb: true,
  };
  #info: ProviderInfo | null = null;
  #bin: string | null = null;

  async detect(fresh = false): Promise<ProviderInfo> {
    if (!fresh && this.#info) return this.#info;
    this.#bin = findBinary("codex");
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
      info.detail = "Не установлен. Установите Codex CLI (npm i -g @openai/codex) и войдите командой codex login.";
      return done();
    }
    const version = (await runCli(this.#bin, ["--version"])).stdout.trim();
    const status = await runCli(this.#bin, ["login", "status"]);
    if (status.code !== 0 || !/logged in/i.test(status.stdout + status.stderr)) {
      info.status = "needs-auth";
      info.detail = `Не выполнен вход${version ? ` · ${version}` : ""}. Откройте терминал и выполните codex login (вход по подписке ChatGPT).`;
      return done();
    }
    info.status = "ok";
    info.detail = `Вход по подписке ChatGPT · без платы за токены${version ? ` · ${version}` : ""}`;
    return done();
  }

  async listModels(): Promise<ModelInfo[]> {
    return MODELS;
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    const info = await this.detect(true);
    return { ok: info.status === "ok", message: info.status === "ok" ? "Codex готов к работе" : (info.detail ?? "Codex недоступен") };
  }

  /** Permissions → sandbox. Codex `exec` cannot ask a human, so "ask" runs inside the stricter sandbox. */
  private sandboxFor(agent: RunRequest["agent"]): string {
    const p = agent.permissions;
    if (p.exec !== "allow" && p.files !== "allow") return "read-only";
    return "workspace-write";
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    const bin = this.#bin ?? findBinary("codex");
    if (!bin) return { finish: "error", error: { code: "not-installed", message: "Codex CLI не установлен" } };
    const common = ["--json", "--color", "never", "-C", req.cwd, "--skip-git-repo-check", "-s", this.sandboxFor(req.agent)];
    if (req.model) common.push("-m", req.model);
    if (req.effort === "high") common.push("-c", 'model_reasoning_effort="high"');
    if (req.effort === "low") common.push("-c", 'model_reasoning_effort="low"');
    if (req.effort === "medium") common.push("-c", 'model_reasoning_effort="medium"');
    const args = req.engineSessionId
      ? ["exec", ...common, "resume", req.engineSessionId, "-"]
      : ["exec", ...common, "-"];

    const cli = new CliSession(bin, args, { cwd: req.cwd });
    const onAbort = (): void => cli.kill();
    req.signal.addEventListener("abort", onAbort, { once: true });
    cli.write(req.system ? `[GlassBot agent profile]\n${req.system}\n\n[Conversation input]\n${req.prompt}` : req.prompt);
    cli.closeStdin();

    const result: ProviderResult = { finish: "stop" };
    const itemText = new Map<string, string>();
    const toolNames = new Map<string, string>();
    let sawCompletion = false;
    let lastError = "";

    try {
      for await (const line of lines(cli.stdout)) {
        if (req.signal.aborted) { result.finish = "aborted"; break; }
        const msg = safeJson(line) as Line | undefined;
        if (!msg || typeof msg !== "object") continue;
        switch (msg.type) {
          case "thread.started":
            if (msg.thread_id) result.engineSessionId = String(msg.thread_id);
            break;
          case "turn.started":
            yield { type: "status", code: "working" };
            break;
          case "turn.completed":
            sawCompletion = true;
            if (msg.usage) {
              result.usage = { input: Number(msg.usage.input_tokens) || 0, output: Number(msg.usage.output_tokens) || 0, cached: Number(msg.usage.cached_input_tokens) || undefined };
              yield { type: "usage", ...result.usage };
            }
            break;
          case "turn.failed":
            sawCompletion = true;
            result.finish = "error";
            result.error = { code: "turn", message: `Codex: ${String(msg.error?.message ?? "ход завершился ошибкой")}` };
            break;
          case "error":
            lastError = String(msg.message ?? "Ошибка Codex");
            break;
          case "item.started":
          case "item.updated":
          case "item.completed": {
            const item = (msg.item ?? {}) as Line;
            const id = String(item.id ?? "");
            const done = msg.type === "item.completed";
            switch (item.type) {
              case "agent_message": {
                const text = String(item.text ?? "");
                const prev = itemText.get(id) ?? "";
                if (text.length > prev.length && text.startsWith(prev)) {
                  const delta = text.slice(prev.length);
                  itemText.set(id, text);
                  yield { type: "text", text: delta };
                } else if (text !== prev) {
                  itemText.set(id, text);
                  yield { type: "text", text: done ? text : "" };
                }
                break;
              }
              case "reasoning":
                if (done && item.text) yield { type: "reasoning", text: String(item.text) };
                else if (!done && item.text) yield { type: "status", code: "reasoning" };
                break;
              case "command_execution": {
                toolNames.set(id, "Bash");
                if (msg.type === "item.started") yield { type: "tool-start", id, name: "Bash", args: { command: item.command }, summary: String(item.command ?? "").slice(0, 160) };
                if (done) yield { type: "tool-end", id, name: "Bash", result: clip(item.aggregated_output), status: item.status === "failed" || (Number(item.exit_code) || 0) !== 0 ? "error" : "done" };
                break;
              }
              case "file_change": {
                toolNames.set(id, "Edit");
                const changes: Array<{ path?: string; kind?: string }> = Array.isArray(item.changes) ? item.changes : [];
                if (msg.type === "item.started") yield { type: "tool-start", id, name: "Edit", args: { changes }, summary: changes.map((c) => `${kindLabel(c.kind)} ${c.path ?? ""}`).join(", ").slice(0, 160) };
                if (done) yield { type: "tool-end", id, name: "Edit", result: changes.map((c) => `${kindLabel(c.kind)}: ${c.path ?? ""}`).join("\n"), status: "done" };
                break;
              }
              case "web_search":
                if (msg.type === "item.started") yield { type: "tool-start", id, name: "WebSearch", args: { query: item.query }, summary: String(item.query ?? "") };
                if (done) yield { type: "tool-end", id, name: "WebSearch", result: "", status: "done" };
                break;
              case "mcp_tool_call": {
                const name = `MCP · ${item.server ?? ""}/${item.tool ?? ""}`;
                toolNames.set(id, name);
                if (msg.type === "item.started") yield { type: "tool-start", id, name, args: item.arguments ?? {}, summary: String(item.tool ?? "") };
                if (done) yield { type: "tool-end", id, name, result: clip(item.result ?? item.error ?? ""), status: item.error ? "error" : "done" };
                break;
              }
              case "error":
                lastError = String(item.message ?? "Ошибка Codex");
                break;
              default:
                break;
            }
            break;
          }
          default:
            break;
        }
      }
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      cli.kill();
    }
    if (result.finish === "aborted") return result;
    if (!sawCompletion) {
      const exit = await Promise.race([cli.exited, new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
      if (req.signal.aborted) return { ...result, finish: "aborted" };
      if (lastError) return { ...result, finish: "error", error: { code: "codex", message: `Codex: ${lastError}` } };
      if (!exit || exit.code !== 0) return { ...result, finish: "error", error: { code: "cli", message: describeCliFailure(cli.stderrTail, exit?.code ?? null, exit?.signal ?? null) } };
    }
    if (lastError && result.finish !== "error") result.error = { code: "codex", message: `Codex: ${lastError}` };
    return result;
  }
}

function clip(text: unknown): string {
  const s = typeof text === "string" ? text : text ? JSON.stringify(text) : "";
  return s.length > 6000 ? s.slice(0, 6000) + "\n… (обрезано)" : s;
}

function kindLabel(kind?: string): string {
  switch (kind) {
    case "add": return "создаёт";
    case "delete": return "удаляет";
    default: return "меняет";
  }
}
