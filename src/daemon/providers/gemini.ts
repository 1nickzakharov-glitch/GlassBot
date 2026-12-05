// Gemini CLI as an engine (Apache-2.0). Headless mode reuses the user's own login.
// Wire format verified against packages/core/src/output/types.ts at v0.33.0 — see docs/providers.md.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelInfo, ProviderInfo } from "../../shared/types.ts";
import { phaseForTool } from "../../shared/util.ts";
import type { Provider, ProviderDef, ProviderEvent, ProviderResult, RunRequest } from "./types.ts";
import { CliSession, describeCliFailure, findBinary, runCli } from "./cli.ts";
import { lines, safeJson } from "./streams.ts";

type Line = Record<string, any>;

const MODELS: ModelInfo[] = [{ id: "", label: "По умолчанию" }];

export class GeminiCliProvider implements Provider {
  readonly def: ProviderDef = {
    id: "gemini-cli",
    kind: "subscription",
    name: "Gemini CLI",
    vendor: "Google · по вашему аккаунту",
    agentic: true,
    supportsTools: true,
    supportsReasoning: false,
    supportsWeb: true,
  };
  #info: ProviderInfo | null = null;
  #bin: string | null = null;

  async detect(fresh = false): Promise<ProviderInfo> {
    if (!fresh && this.#info) return this.#info;
    this.#bin = findBinary("gemini");
    const info: ProviderInfo = {
      id: this.def.id,
      kind: this.def.kind,
      name: this.def.name,
      vendor: this.def.vendor,
      status: "not-installed",
      models: MODELS,
      defaultModel: "",
      supportsTools: true,
      supportsReasoning: false,
      supportsWeb: true,
      agentic: true,
    };
    const done = (): ProviderInfo => (this.#info = info);
    if (!this.#bin) {
      info.detail = "Не установлен. Установите Gemini CLI (npm i -g @google/gemini-cli) и войдите командой gemini.";
      return done();
    }
    const version = (await runCli(this.#bin, ["--version"])).stdout.trim();
    info.detail = version;
    // Existence of cached credentials is not proof the account still works: the real check is `test()`.
    const hasCreds = existsSync(join(homedir(), ".gemini", "oauth_creds.json"));
    if (!hasCreds) {
      info.status = "needs-auth";
      info.detail = `Не выполнен вход${version ? ` · ${version}` : ""}. Запустите gemini в терминале и войдите в аккаунт Google.`;
      return done();
    }
    info.status = "ok";
    info.detail = `Найден вход в аккаунт Google${version ? ` · ${version}` : ""}`;
    return done();
  }

  async listModels(): Promise<ModelInfo[]> {
    return MODELS;
  }

  /** Real network check (no model call): asks the CLI to list sessions, which authenticates. */
  async test(): Promise<{ ok: boolean; message: string }> {
    const info = await this.detect(true);
    if (info.status !== "ok") return { ok: false, message: info.detail ?? "Gemini CLI недоступен" };
    if (!this.#bin) return { ok: false, message: "Gemini CLI не установлен" };
    const res = await runCli(this.#bin, ["--list-sessions"], { cwd: process.cwd(), timeoutMs: 20_000 });
    if (res.code === 0 && !/Error authenticating/i.test(res.stderr + res.stdout)) {
      this.#info!.detail = "Вход работает · по вашему аккаунту Google";
      return { ok: true, message: "Gemini CLI готов к работе" };
    }
    const ineligible = /IneligibleTierError|no longer supported/i.test(res.stderr + res.stdout);
    this.#info!.status = "error";
    this.#info!.detail = ineligible
      ? "Google больше не поддерживает этот клиент для вашего тарифа (нужен Antigravity или платный тариф)"
      : "Вход не работает — войдите заново командой gemini в терминале";
    return { ok: false, message: this.#info!.detail };
  }

  private approvalMode(agent: RunRequest["agent"], unattended: boolean): string {
    const p = agent.permissions;
    if (p.exec === "allow" && p.files === "allow" && !unattended) return "yolo";
    if (p.exec === "deny" && p.files === "deny") return "plan";
    return "default";
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    const bin = this.#bin ?? findBinary("gemini");
    if (!bin) return { finish: "error", error: { code: "not-installed", message: "Gemini CLI не установлен" } };
    const mode = this.approvalMode(req.agent, !!req.unattended);
    const prompt = req.system ? `[GlassBot agent profile]\n${req.system}\n\n[Conversation input]\n${req.prompt}` : req.prompt;
    const args = ["-p", prompt, "-o", "stream-json", "--approval-mode", mode];
    if (req.model) args.push("-m", req.model);
    if (mode === "yolo") args.push("-s");
    if (req.engineSessionId) args.push("-r", req.engineSessionId);

    const cli = new CliSession(bin, args, { cwd: req.cwd });
    const onAbort = (): void => cli.kill();
    req.signal.addEventListener("abort", onAbort, { once: true });
    cli.closeStdin();

    const result: ProviderResult = { finish: "stop" };
    const toolNames = new Map<string, string>();
    let sawResult = false;
    let lastError = "";

    try {
      for await (const line of lines(cli.stdout)) {
        if (req.signal.aborted) { result.finish = "aborted"; break; }
        const msg = safeJson(line) as Line | undefined;
        if (!msg || typeof msg !== "object") continue;
        switch (msg.type) {
          case "init":
            if (msg.session_id) result.engineSessionId = String(msg.session_id);
            break;
          case "message":
            if (msg.role === "assistant" && typeof msg.content === "string" && msg.content) yield { type: "text", text: msg.content };
            break;
          case "tool_use":
            toolNames.set(String(msg.tool_id), String(msg.tool_name));
            yield { type: "status", code: phaseForTool(String(msg.tool_name)) };
            yield { type: "tool-start", id: String(msg.tool_id), name: String(msg.tool_name), args: msg.parameters ?? {}, summary: summarizeTool(msg.tool_name, msg.parameters) };
            break;
          case "tool_result": {
            const name = toolNames.get(String(msg.tool_id)) ?? "tool";
            const out = String(msg.output ?? msg.error?.message ?? "");
            yield { type: "tool-end", id: String(msg.tool_id), name, result: out.slice(0, 6000), status: msg.status === "error" ? "error" : "done" };
            break;
          }
          case "error":
            if (msg.severity !== "warning") lastError = String(msg.message ?? "Ошибка Gemini CLI");
            break;
          case "result":
            sawResult = true;
            if (msg.status === "error") {
              result.finish = "error";
              result.error = { code: "gemini", message: `Gemini: ${String(msg.error?.message ?? (lastError || "ошибка выполнения"))}` };
            }
            if (msg.stats) {
              result.usage = { input: Number(msg.stats.input_tokens) || 0, output: Number(msg.stats.output_tokens) || 0, cached: Number(msg.stats.cached) || undefined };
              yield { type: "usage", ...result.usage };
            }
            break;
          default:
            break;
        }
      }
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      cli.kill();
    }
    if (result.finish === "aborted") return result;
    if (!sawResult) {
      const exit = await Promise.race([cli.exited, new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
      if (req.signal.aborted) return { ...result, finish: "aborted" };
      const message = lastError ? `Gemini: ${lastError}` : describeCliFailure(cli.stderrTail, exit?.code ?? null, exit?.signal ?? null);
      return { ...result, finish: "error", error: { code: "gemini", message } };
    }
    return result;
  }
}


function summarizeTool(name: unknown, params: unknown): string {
  const p = params && typeof params === "object" ? (params as Line) : {};
  return String(p.command ?? p.pattern ?? p.path ?? p.file_path ?? p.query ?? p.url ?? "").slice(0, 160);
}
