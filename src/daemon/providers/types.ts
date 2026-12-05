// What every model engine implements. The engine speaks only in these types,
// so adding a provider never touches the run loop or the UI.
import type { Agent, Effort, ModelInfo, PhaseCode, ProviderInfo } from "../../shared/types.ts";

export type ToolCall = { id: string; name: string; args: unknown };

export type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls?: ToolCall[] }
  | { role: "tool"; id: string; name: string; content: string };

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema of the arguments */
  parameters: Record<string, unknown>;
}

export interface RunRequest {
  sessionId: string;
  agent: Agent;
  model: string;
  effort: Effort;
  maxOutputTokens?: number;
  system: string;
  /** earlier turns of the visible thread */
  history: Turn[];
  /** the new user message (attachments already folded in as text) */
  prompt: string;
  /** engine-owned conversation id from a previous run, if any */
  engineSessionId?: string;
  cwd: string;
  signal: AbortSignal;
  /** tools the engine may expose to the model (function calling) */
  tools: ToolDef[];
  /** background run (routine): engines must never wait for a human */
  unattended?: boolean;
}

export interface QuotaWindow {
  label: string;
  /** 0..100 */
  usedPercent: number;
  resetsAt?: string;
}

/** The engine wants to do something the user must approve first. */
export interface ApprovalRequest {
  id: string;
  tool: string;
  title: string;
  description?: string;
  args: unknown;
  /** ready-made "always allow" rules the engine can persist itself */
  hasSessionRule?: boolean;
}

export type ApprovalDecision =
  | { behavior: "allow"; scope: "once" | "always"; updatedInput?: unknown }
  | { behavior: "deny"; message: string };

export type ProviderEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool-start"; id: string; name: string; args?: unknown; summary?: string }
  | { type: "tool-end"; id: string; name: string; result: string; status: "done" | "error" | "denied" }
  | { type: "usage"; input: number; output: number; cached?: number }
  | { type: "status"; code: PhaseCode }
  | { type: "engine-session"; id: string }
  | { type: "quota"; windows: QuotaWindow[] }
  | { type: "approval-request"; request: ApprovalRequest; respond: (decision: ApprovalDecision) => void };

export interface ModelRef {
  id: string;
  label?: string;
  /** free-text models are allowed for engines whose catalog cannot be listed */
  custom?: boolean;
}

export interface Usage {
  input: number;
  output: number;
  cached?: number;
}

export interface ProviderResult {
  finish: "stop" | "length" | "tool-call" | "error" | "aborted";
  toolCalls?: ToolCall[];
  error?: { code: string; message: string };
  usage?: Usage;
  /** when the engine reports spend itself (API-key users of a subscription CLI) */
  costUsd?: number;
  engineSessionId?: string;
}

export interface ProviderDef {
  id: string;
  kind: ProviderInfo["kind"];
  name: string;
  vendor: string;
  /** the engine can act on the computer (files, commands, browser) by itself */
  agentic: boolean;
  supportsTools: boolean;
  supportsReasoning: boolean;
  supportsWeb: boolean;
}

export interface Provider {
  readonly def: ProviderDef;
  /** Current status + models. `fresh` forces a network / CLI check instead of a cached answer. */
  detect(fresh?: boolean): Promise<ProviderInfo>;
  listModels(): Promise<ModelInfo[]>;
  test(): Promise<{ ok: boolean; message: string }>;
  run(req: RunRequest): AsyncGenerator<ProviderEvent, ProviderResult, void>;
}

export class ProviderError extends Error {
  code: string;
  status: number;
  retryable: boolean;
  constructor(message: string, opts: { code?: string; status?: number; retryable?: boolean } = {}) {
    super(message);
    this.code = opts.code ?? "provider";
    this.status = opts.status ?? 0;
    this.retryable = opts.retryable ?? false;
  }
}

/** Human-readable reason for a failed HTTP call to an API provider. */
export function describeHttpError(status: number, body: string): { code: string; message: string; retryable: boolean } {
  const detail = body.replace(/\s+/g, " ").slice(0, 220);
  if (status === 401 || status === 403) return { code: "auth", message: `Ключ не принят (${status}). ${detail}`, retryable: false };
  if (status === 402) return { code: "quota", message: `Недостаточно средств на балансе провайдера. ${detail}`, retryable: false };
  if (status === 404) return { code: "not-found", message: `Модель или эндпоинт не найден (404). ${detail}`, retryable: false };
  if (status === 429) return { code: "rate-limit", message: `Превышен лимит запросов (429). Попробуйте через минуту. ${detail}`, retryable: true };
  if (status === 400) return { code: "bad-request", message: `Провайдер отклонил запрос (400). ${detail}`, retryable: false };
  if (status >= 500) return { code: "server", message: `Провайдер недоступен (${status}). ${detail}`, retryable: true };
  return { code: "http", message: `Ошибка провайдера (${status}). ${detail}`, retryable: false };
}
