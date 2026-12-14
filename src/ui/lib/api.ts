import { isPhone, phoneRequest } from "./phone.ts";
// Typed client for the local daemon. Every mutation carries the custom header the server requires.
import type { Agent, Attachment, BranchInfo, CardPreview, SharedCard, Id, Message, ModelInfo, ProviderInfo, Routine, RoutineRun, Schedule, Session, Settings, Skill, StateSnapshot } from "../../shared/types.ts";

export type { BranchInfo };


interface Page {
  session: Session;
  messages: Message[];
  branches: Record<Id, BranchInfo>;
}

const HEADER = "x-glasshouse-request";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { [HEADER]: "1" } };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    if (isPhone) {
      const response = await phoneRequest(method,path,body);
      res = new Response(response.json,{status:response.status});
    } else res = await fetch(path, init);
  } catch (err) {
    throw new ApiError(0, "network", err instanceof Error ? err.message : "Нет связи с приложением");
  }
  const text = await res.text();
  let data: unknown = undefined;
  try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | undefined)?.error;
    throw new ApiError(res.status, e?.code ?? "http", e?.message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  state: () => call<StateSnapshot>("GET", "/api/state"),
  messages: (id: Id) => call<Page>("GET", `/api/sessions/${id}/messages`),
  createSession: (b: { kind: "chat" | "room"; agentId?: Id; memberIds?: Id[]; title?: string }) =>
    call<{ session: Session; messages: Message[] }>("POST", "/api/sessions", b),
  updateSession: (id: Id, b: { title?: string; pinned?: boolean; autoHandoff?: boolean; memberIds?: Id[] }) => call<{ session: Session }>("PATCH", `/api/sessions/${id}`, b),
  deleteSession: (id: Id) => call<{ ok: true }>("DELETE", `/api/sessions/${id}`),
  focus: (sessionId: Id | null) => call<{ ok: true }>("POST", "/api/focus", { sessionId }),
  send: (id: Id, b: { text: string; attachments?: Attachment[]; expectedParent?: Id | null }) =>
    call<{ message: Message; queued: number }>("POST", `/api/sessions/${id}/messages`, b),
  stop: (id: Id) => call<{ stopped: boolean }>("POST", `/api/sessions/${id}/stop`, {}),
  regenerate: (id: Id, messageId: Id) => call<{ ok: true }>("POST", `/api/sessions/${id}/regenerate`, { messageId }),
  edit: (id: Id, b: { messageId: Id; text: string; attachments?: Attachment[] }) => call<{ message: Message }>("POST", `/api/sessions/${id}/edit`, b),
  branch: (id: Id, messageId: Id) => call<Page>("POST", `/api/sessions/${id}/branch`, { messageId }),
  decide: (approvalId: string, b: { behavior: "allow" | "deny"; scope?: "once" | "always" }) => call<{ ok: true }>("POST", `/api/approvals/${approvalId}`, b),
  search: (q: string) => call<{ hits: Array<{ sessionId: Id; messageId: Id; role: string; createdAt: number; snippet: string }> }>("GET", `/api/search?q=${encodeURIComponent(q)}`),

  createAgent: (b: Partial<Agent>) => call<Agent>("POST", "/api/agents", b),
  updateAgent: (id: Id, b: Partial<Agent>) => call<Agent>("PATCH", `/api/agents/${id}`, b),
  deleteAgent: (id: Id) => call<{ ok: true }>("DELETE", `/api/agents/${id}`),
  previewCard: (card: unknown) => call<CardPreview>("POST", "/api/agents/card-preview", card),
  shareCard: (id: Id) => call<SharedCard>("GET", `/api/agents/${id}/share`),
  confirmCardInstall: (id: Id, receipt: string) => call<SharedCard>("POST", `/api/agents/${id}/share/confirm`, { receipt }),
  importCard: (card: unknown) => call<Agent & { installReceipt?: string }>("POST", "/api/agents/import", card),

  detectProviders: () => call<ProviderInfo[]>("POST", "/api/providers/detect", {}),
  refreshProvider: (id: string) => call<ProviderInfo | null>("POST", `/api/providers/${id}/refresh`, {}),
  testProvider: (id: string) => call<{ ok: boolean; message: string }>("POST", `/api/providers/${id}/test`, {}),
  providerModels: (id: string) => call<{ models: ModelInfo[] }>("GET", `/api/providers/${id}/models`),
  providerConfig: (id: string, b: { baseUrl?: string; model?: string; label?: string }) => call<{ ok: true }>("PUT", `/api/providers/${id}/config`, b),
  setKey: (id: string, key: string) => call<{ ok: true }>("PUT", `/api/providers/${id}/key`, { key }),
  deleteKey: (id: string) => call<{ ok: true }>("DELETE", `/api/providers/${id}/key`),

  createRoutine: (body: { agentId: Id; title: string; prompt: string; schedule: Schedule }) => call<Routine>("POST", "/api/routines", body),
  updateRoutine: (id: Id, body: { enabled: boolean } | { schedule: Schedule }) => call<Routine>("PATCH", `/api/routines/${id}`, body),
  deleteRoutine: (id: Id) => call<{ ok: true }>("DELETE", `/api/routines/${id}`),
  runRoutine: (id: Id) => call<RoutineRun>("POST", `/api/routines/${id}/run`, {}),
  createSkill: (b: { name: string; description: string; body: string; icon?: string }) => call<Skill>("POST", "/api/skills", b),
  deleteSkill: (id: string) => call<{ ok: true }>("DELETE", `/api/skills/${id}`),
  updateSettings: (b: Record<string, unknown>) => call<{ settings: Settings }>("PATCH", "/api/settings", b),
  finishOnboarding: () => call<{ ok: true }>("POST", "/api/onboarding", {}),
};

export type { Routine, RoutineRun };
