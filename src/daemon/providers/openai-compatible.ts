// One adapter for every OpenAI-compatible Chat Completions endpoint:
// OpenRouter, OpenAI, Anthropic (compat), Gemini (compat), xAI, Groq, DeepSeek, Mistral,
// Ollama, LM Studio and any custom base URL.
import type { ModelInfo, ProviderInfo } from "../../shared/types.ts";
import { describeHttpError, type Provider, type ProviderDef, type ProviderEvent, type ProviderResult, type RunRequest, type Turn } from "./types.ts";
import { readText, safeJson, sse } from "./streams.ts";
import { getProviderConfig } from "../store/config.ts";
import { getSecret } from "../secrets.ts";

interface Compat {
  /** where chain-of-thought arrives in the delta, if the endpoint exposes it */
  reasoningField: "reasoning" | "reasoning_content" | null;
  /** sends `reasoning_effort` */
  effortParam: boolean;
  /** OpenRouter server-side plugins (`web`) */
  webPlugin: boolean;
  /** local runtime: no key, probe the endpoint instead */
  local: boolean;
}

interface Spec {
  id: string;
  def: ProviderDef;
  baseUrl: string;
  compat: Compat;
}

const DEFS: Spec[] = [
  { id: "openrouter", def: { id: "openrouter", kind: "api", name: "OpenRouter", vendor: "OpenRouter", agentic: false, supportsTools: true, supportsReasoning: true, supportsWeb: true }, baseUrl: "https://openrouter.ai/api/v1", compat: { reasoningField: "reasoning", effortParam: true, webPlugin: true, local: false } },
  { id: "openai", def: { id: "openai", kind: "api", name: "OpenAI", vendor: "OpenAI", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "https://api.openai.com/v1", compat: { reasoningField: null, effortParam: true, webPlugin: false, local: false } },
  { id: "anthropic", def: { id: "anthropic", kind: "api", name: "Anthropic", vendor: "Anthropic", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "https://api.anthropic.com/v1", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: false } },
  { id: "google", def: { id: "google", kind: "api", name: "Google Gemini", vendor: "Google", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: false } },
  { id: "xai", def: { id: "xai", kind: "api", name: "xAI Grok", vendor: "xAI", agentic: false, supportsTools: true, supportsReasoning: true, supportsWeb: false }, baseUrl: "https://api.x.ai/v1", compat: { reasoningField: "reasoning_content", effortParam: false, webPlugin: false, local: false } },
  { id: "groq", def: { id: "groq", kind: "api", name: "Groq", vendor: "Groq", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "https://api.groq.com/openai/v1", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: false } },
  { id: "deepseek", def: { id: "deepseek", kind: "api", name: "DeepSeek", vendor: "DeepSeek", agentic: false, supportsTools: true, supportsReasoning: true, supportsWeb: false }, baseUrl: "https://api.deepseek.com/v1", compat: { reasoningField: "reasoning_content", effortParam: false, webPlugin: false, local: false } },
  { id: "mistral", def: { id: "mistral", kind: "api", name: "Mistral", vendor: "Mistral AI", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "https://api.mistral.ai/v1", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: false } },
  { id: "ollama", def: { id: "ollama", kind: "local", name: "Ollama", vendor: "Локально", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "http://127.0.0.1:11434/v1", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: true } },
  { id: "lmstudio", def: { id: "lmstudio", kind: "local", name: "LM Studio", vendor: "Локально", agentic: false, supportsTools: true, supportsReasoning: false, supportsWeb: false }, baseUrl: "http://127.0.0.1:1234/v1", compat: { reasoningField: null, effortParam: false, webPlugin: false, local: true } },
  { id: "custom", def: { id: "custom", kind: "api", name: "Другой провайдер", vendor: "OpenAI-совместимый", agentic: false, supportsTools: true, supportsReasoning: true, supportsWeb: false }, baseUrl: "", compat: { reasoningField: "reasoning_content", effortParam: true, webPlugin: false, local: false } },
];

export const COMPAT_IDS = DEFS.map((d) => d.id);

const IDLE_MS = 90_000;

function withTimeout(ms: number): AbortSignal {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  t.unref?.();
  return c.signal;
}

function parseRateReset(value: string): string | undefined {
  if (!/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(value)) return undefined;
  const units = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
  let ms = 0;
  for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) ms += Number(amount) * units[unit as keyof typeof units];
  return ms > 0 && ms < 31 * units.d ? new Date(Date.now() + ms).toISOString() : undefined;
}

function toMessages(system: string, history: Turn[], prompt: string) {
  const out: Array<Record<string, unknown>> = [];
  if (system) out.push({ role: "system", content: system });
  for (const t of history) {
    if (t.role === "user") out.push({ role: "user", content: t.text });
    else if (t.role === "assistant") {
      out.push({
        role: "assistant",
        content: t.text || null,
        ...(t.toolCalls?.length ? { tool_calls: t.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) } : {}),
      });
    } else out.push({ role: "tool", tool_call_id: t.id, content: t.content });
  }
  out.push({ role: "user", content: prompt });
  return out;
}

export class OpenAICompatProvider implements Provider {
  readonly def: ProviderDef;
  #info: ProviderInfo | null = null;

  private spec: Spec;

  constructor(spec: Spec) {
    this.spec = spec;
    this.def = spec.def;
  }

  get id(): string {
    return this.spec.id;
  }

  private baseUrl(): string {
    const cfg = getProviderConfig(this.spec.id);
    return (cfg.baseUrl || this.spec.baseUrl).replace(/\/+$/, "");
  }

  private headers(key: string | null): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (key) h.Authorization = `Bearer ${key}`;
    if (this.spec.id === "openrouter") h["X-Title"] = "GlassBot";
    return h;
  }

  async detect(fresh = false): Promise<ProviderInfo> {
    if (!fresh && this.#info) return this.#info;
    const base = this.baseUrl();
    const key = this.spec.compat.local ? null : await getSecret(this.spec.id);
    const cfg = getProviderConfig(this.spec.id);
    const info: ProviderInfo = {
      id: this.spec.id,
      kind: this.spec.def.kind,
      name: cfg.label || this.spec.def.name,
      ...(cfg.label ? { label: cfg.label } : {}),
      vendor: this.spec.def.vendor,
      status: "not-configured",
      hasKey: !!key,
      baseUrl: base || undefined,
      models: this.#info?.models ?? [],
      defaultModel: cfg.model,
      efforts: this.spec.compat.effortParam ? ["low", "medium", "high"] : undefined,
      supportsTools: this.spec.def.supportsTools,
      supportsReasoning: this.spec.def.supportsReasoning,
      supportsWeb: this.spec.compat.webPlugin,
      agentic: this.spec.def.agentic,
    };
    const done = (): ProviderInfo => {
      if (!info.defaultModel) info.defaultModel = info.models[0]?.id;
      this.#info = info;
      return info;
    };
    if (!base) {
      info.detail = "Укажите адрес API (Base URL) и ключ";
      return done();
    }
    if (!this.spec.compat.local && !key) {
      info.detail = "Вставьте API-ключ — он сохранится в Связке ключей";
      return done();
    }
    try {
      const res = await fetch(`${base}/models`, { headers: this.headers(key), signal: withTimeout(6000) });
      if (!res.ok) {
        const err = describeHttpError(res.status, await readText(res));
        info.status = err.code === "auth" ? "needs-auth" : "error";
        info.detail = err.message;
      } else {
        const j = safeJson(await res.text()) as { data?: Array<{ id: string; name?: string }> } | undefined;
        info.models = (j?.data ?? [])
          .map((m) => ({ id: m.id, label: m.name && m.name !== m.id ? m.name : undefined, tools: true }))
          .sort((a, b) => a.id.localeCompare(b.id));
        info.status = "ok";
        info.detail = `${info.models.length} моделей`;
      }
    } catch {
      info.status = "error";
      info.detail = this.spec.compat.local ? "Не запущен — откройте приложение и нажмите «Проверить»" : "Нет связи с провайдером";
    }
    return done();
  }

  async listModels(): Promise<ModelInfo[]> {
    return (await this.detect(true)).models;
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    const info = await this.detect(true);
    return {
      ok: info.status === "ok",
      message: info.status === "ok" ? `Соединение есть · ${info.models.length} моделей` : (info.detail ?? "Нет соединения"),
    };
  }

  async *run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void> {
    const base = this.baseUrl();
    const key = this.spec.compat.local ? null : await getSecret(this.spec.id);
    if (!base) return { finish: "error", error: { code: "no-base-url", message: "Не указан адрес API" } };
    if (!this.spec.compat.local && !key) {
      return { finish: "error", error: { code: "no-key", message: `У провайдера «${this.spec.def.name}» нет API-ключа` } };
    }

    const body: Record<string, unknown> = {
      model: req.model,
      messages: toMessages(req.system, req.history, req.prompt),
      stream: true,
      ...(req.maxOutputTokens ? { [this.id === "openai" ? "max_completion_tokens" : "max_tokens"]: req.maxOutputTokens } : {}),
      stream_options: { include_usage: true },
    };
    if (req.effort !== "auto" && this.spec.compat.effortParam) body.reasoning_effort = req.effort;
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }

    // Abort if nothing arrives for a while (covers time-to-first-byte and stalled streams).
    const idle = new AbortController();
    let idleTimer: NodeJS.Timeout | undefined;
    const arm = (): void => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(new Error("idle")), IDLE_MS);
    };
    arm();

    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: this.headers(key),
        body: JSON.stringify(body),
        signal: AbortSignal.any([req.signal, idle.signal]),
      });
    } catch (err) {
      clearTimeout(idleTimer);
      if (req.signal.aborted) return { finish: "aborted" };
      const why = idle.signal.aborted ? "Истекло время ожидания ответа" : "Не удалось подключиться";
      return { finish: "error", error: { code: idle.signal.aborted ? "timeout" : "network", message: `${why}: ${this.spec.def.name}. ${err instanceof Error ? err.message : ""}`.trim() } };
    }
    const windows = ["requests", "tokens"].flatMap((metric) => {
      const limit = Number(res.headers.get(`x-ratelimit-limit-${metric}`));
      const remaining = res.headers.get(`x-ratelimit-remaining-${metric}`);
      if (!Number.isFinite(limit) || limit <= 0 || remaining === null || !Number.isFinite(Number(remaining))) return [];
      const reset = res.headers.get(`x-ratelimit-reset-${metric}`) ?? "";
      const retry = parseRateReset(reset);
      return [{
        label: metric === "requests" ? "API · requests" : "API · tokens",
        usedPercent: Math.max(0, Math.min(100, (1 - Number(remaining) / limit) * 100)),
        ...(retry ? { resetsAt: retry } : {}),
      }];
    });
    if (windows.length) yield { type: "quota", windows };
    if (!res.ok || !res.body) {
      try {
        return res.ok
          ? { finish: "error", error: { code: "empty", message: "Пустой ответ провайдера" } }
          : { finish: "error", error: describeHttpError(res.status, await readText(res)) };
      } finally { clearTimeout(idleTimer); }
    }

    const toolCalls: Array<{ id: string; name: string; args: string }> = [];
    let finish: ProviderResult["finish"] = "stop";
    let usage: ProviderResult["usage"];
    let sawText = false;
    let terminal = false;
    try {
      for await (const frame of sse(res.body)) {
        arm();
        if (req.signal.aborted) { finish = "aborted"; break; }
        if (frame.data.trim() === "[DONE]") { terminal = true; break; }
        const j = safeJson(frame.data) as {
          error?: { message?: string; code?: string | number };
          choices?: Array<{
            delta?: {
              content?: string | null;
              reasoning?: string;
              reasoning_content?: string;
              tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>;
            };
            finish_reason?: string | null;
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
        } | undefined;
        if (!j) continue;
        if (j.error) return { finish: "error", error: { code: String(j.error.code ?? "provider"), message: j.error.message ?? "Ошибка провайдера" } };
        const choice = j.choices?.[0];
        const delta = choice?.delta;
        if (delta?.content) {
          sawText = true;
          yield { type: "text", text: delta.content };
        }
        const reasoning = this.spec.compat.reasoningField ? delta?.[this.spec.compat.reasoningField] : undefined;
        if (reasoning) yield { type: "reasoning", text: reasoning };
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            const slot = toolCalls[tc.index] ?? (toolCalls[tc.index] = { id: "", name: "", args: "" });
            if (tc.id) slot.id = tc.id;
            if (tc.function?.name) slot.name += tc.function.name;
            if (tc.function?.arguments) slot.args += tc.function.arguments;
          }
        }
        if (choice?.finish_reason) {
          terminal = true;
          finish = choice.finish_reason === "tool_calls" ? "tool-call" : choice.finish_reason === "length" ? "length" : "stop";
        }
        if (j.usage) {
          usage = { input: j.usage.prompt_tokens ?? 0, output: j.usage.completion_tokens ?? 0, cached: j.usage.prompt_tokens_details?.cached_tokens };
          yield { type: "usage", ...usage };
        }
      }
    } catch (err) {
      if (req.signal.aborted) return { finish: "aborted", usage };
      const why = idle.signal.aborted ? "Поток ответа остановился" : "Поток ответа оборвался";
      return { finish: "error", error: { code: idle.signal.aborted ? "timeout" : "stream", message: `${why}${err instanceof Error ? `: ${err.message}` : ""}` }, usage };
    } finally {
      clearTimeout(idleTimer);
    }
    if (!terminal && finish !== "aborted") {
      return { finish: "error", error: { code: "stream", message: "Провайдер закрыл поток до завершения ответа" }, usage };
    }

    const calls = toolCalls.filter((c) => c.name).map((c) => {
      let args: unknown = {};
      try { args = JSON.parse(c.args || "{}"); } catch { args = { _raw: c.args }; }
      return { id: c.id || `call_${Math.random().toString(36).slice(2, 10)}`, name: c.name, args };
    });
    if (finish === "stop" && calls.length) finish = "tool-call";
    if (finish === "stop" && !sawText && !calls.length) {
      return { finish: "error", error: { code: "empty", message: "Модель вернула пустой ответ" }, usage };
    }
    return { finish, toolCalls: calls.length ? calls : undefined, usage };
  }
}

export function createCompatProviders(): OpenAICompatProvider[] {
  return DEFS.map((spec) => new OpenAICompatProvider(spec));
}
