// Shared protocol vocabulary: the single language spoken by the daemon and the UI.
// Everything that crosses the HTTP/SSE boundary is typed here.

export type Id = string;

export type Perm = "deny" | "ask" | "allow";
export type Effort = "auto" | "low" | "medium" | "high";

export const AVATAR_SHAPES = ["circle", "triangle", "squircle", "diamond"] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

export interface AgentVisual {
  shape: AvatarShape;
  /** hex color from the agent palette */
  color: string;
}

export const CARD_FINISHES = ["chrome", "obsidian"] as const;
export type CardFinish = (typeof CARD_FINISHES)[number];

export function cardFinish(value: unknown): CardFinish {
  return value === "obsidian" ? value : "chrome";
}

export const OBSIDIAN_INSTALLS = 5;

export function isCardSource(value: unknown): value is string {
  return typeof value === "string" && /^[A-F0-9]{20}$/.test(value);
}

export interface CardPreview {
  number?: string;
  foil?: 0 | 1 | 2;
  finish?: CardFinish;
  name: string;
  role: string;
  visual: AgentVisual;
  instructions: string;
  greeting: string;
  modelHint: string;
}

export interface SharedCard extends CardPreview {
  code: string;
  number: string;
  qr?: string;
  qrModules?: number;
  installs: number;
  installReceipt?: string;
  card: unknown;
}

export interface ModelSelection {
  providerId: string;
  model?: string;
}

export interface Agent {
  id: Id;
  name: string;
  /** one-line role shown on cards and in the sidebar */
  role: string;
  /** system prompt */
  persona: string;
  /** first message of a fresh chat; empty string = none */
  greeting: string;
  visual: AgentVisual;
  createdAt: number;
  installedCardSource?: string;
  providerId?: string;
  model?: string;
  effort: Effort;
  accessMode?: "chat" | "provider";
  fallback?: ModelSelection | null;
  helper?: ModelSelection | null;
  skills: string[];
  permissions: { files: Perm; exec: Perm; browser: Perm; web: Perm };
  memory: { enabled: boolean; facts: string[] };
  builtin?: boolean;
}

export interface Session {
  id: Id;
  kind: "chat" | "room";
  /** 1:1 chat owner */
  agentId?: Id;
  /** room members */
  memberIds?: Id[];
  autoHandoff?: boolean;
  title?: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  unread: number;
  preview?: string;
  /** engine-owned conversation ids per provider (Claude session id, Codex thread id…) */
  engine?: Record<string, string>;
  /** last message id each engine session has seen; anything else means "out of sync" */
  engineUpTo?: Record<string, string>;
  workspace?: string;
  /** id of the last message on the visible branch (branching: edits and regenerations create siblings) */
  head: Id | null;
}

export interface Attachment {
  name: string;
  size: number;
  kind: "file" | "image";
  /** extracted text for text-like files */
  text?: string;
  /** data URL for images (small) or a daemon-served path */
  url?: string;
}

export interface ProposalAction {
  id: string;
  label: string;
  style: "primary" | "secondary" | "danger";
}

export type Part =
  | { type: "text"; id?: string; text: string }
  | { type: "reasoning"; id?: string; text: string }
  | {
      type: "tool";
      id: string;
      name: string;
      args?: unknown;
      result?: string;
      status: "running" | "done" | "error" | "denied";
      summary?: string;
    }
  | {
      type: "approval";
      id: string;
      tool: string;
      title: string;
      detail?: string;
      args?: unknown;
      state: "pending" | "allowed" | "denied" | "expired";
      /** "once" | "always" when allowed; who decided when not the user */
      scope?: "once" | "always";
      decidedBy?: "user" | "timeout" | "system";
    }
  | { type: "attachments"; items: Attachment[] }
  | {
      type: "artifact";
      id: string;
      kind: "html" | "markdown";
      title: string;
      content: string;
    }
  | {
      type: "proposal";
      id: string;
      title: string;
      body?: string;
      items?: string[];
      actions: ProposalAction[];
      artifactId?: string;
      state: "pending" | "done";
      chosen?: string;
    };

export type MsgStatus = "queued" | "streaming" | "done" | "stopped" | "error";

/** What the agent is doing right now; the UI turns these into localized phrases. */
export type PhaseCode =
  | "thinking"
  | "reasoning"
  | "routing"
  | "working"
  | "writing"
  | "reading"
  | "editing"
  | "running"
  | "searching"
  | "awaiting-approval"
  | "context";

export type StepKind = "request" | "reasoning" | "tool" | "approval" | "response" | "error" | "note";

export interface Step {
  id: string;
  kind: StepKind;
  title: string;
  detail?: string;
  at: number;
  durationMs?: number;
  status?: "running" | "done" | "error" | "denied";
  /** request steps: estimated size of the prompt */
  tokens?: number;
}

export interface RunInfo {
  id: Id;
  sessionId: Id;
  messageId: Id;
  agentId?: Id;
  providerId: string;
  model: string;
  status: "running" | "awaiting" | "done" | "stopped" | "error";
  startedAt: number;
  endedAt?: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  steps: Step[];
}

export interface Message {
  id: Id;
  sessionId: Id;
  /** branching: previous message in the visible thread (null = thread root) */
  parentId: Id | null;
  role: "user" | "assistant" | "system";
  /** who is speaking (assistant messages) */
  agentId?: Id;
  parts: Part[];
  status: MsgStatus;
  error?: { code: string; message: string };
  createdAt: number;
  run?: RunInfo;
  edited?: boolean;
  /** not typed by the user: sent by an automation on a schedule */
  origin?: "automation";
}

export interface PendingApproval {
  id: Id;
  sessionId: Id;
  messageId: Id;
  agentId: Id;
  tool: string;
  title: string;
  expiresAt: number;
}

export type RunEvent =
  | { type: "approval.pending"; approval: PendingApproval }
  | { type: "approval.closed"; approvalId: Id }
  | { type: "run.started"; run: RunInfo }
  | { type: "run.status"; runId: Id; status: RunInfo["status"] }
  | { type: "run.step"; runId: Id; step: Step }
  | { type: "message.delta"; sessionId: Id; messageId: Id; runId: Id; part: "text" | "reasoning"; partId: string; text: string }
  | { type: "message.part"; sessionId: Id; messageId: Id; part: Part }
  | { type: "message.status"; sessionId: Id; messageId: Id; status: MsgStatus; error?: Message["error"] }
  | { type: "message.updated"; message: Message }
  | { type: "message.removed"; sessionId: Id; messageId: Id }
  | { type: "session.updated"; session: Session }
  | { type: "session.removed"; sessionId: Id }
  | { type: "agents.changed" }
  | { type: "providers.changed" }
  | { type: "routines.changed" }
  | { type: "skills.changed" }
  | { type: "settings.changed"; settings: Settings }
  | { type: "typing"; sessionId: Id; agentId?: Id; on: boolean }
  | { type: "phase"; runId: Id; code: PhaseCode }
  | { type: "queue"; sessionId: Id; count: number }
  | { type: "usage"; usage: StateSnapshot["usage"] }
  | { type: "resync" }
  | { type: "ui.reload" }
  | { type: "toast"; level: "info" | "success" | "error"; text: string };

export type ProviderStatus =
  | "ok"
  | "needs-auth"
  | "not-installed"
  | "not-configured"
  | "error"
  | "unchecked"
  | "checking"
  /** the vendor refused this client (policy / tier) */
  | "blocked";

export interface ModelInfo {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutput?: number;
  /** USD per 1M tokens */
  inputCost?: number;
  outputCost?: number;
  reasoning?: boolean;
  tools?: boolean;
}

export interface ProviderInfo {
  id: string;
  kind: "subscription" | "api" | "local" | "mock";
  name: string;
  /** user-defined name of a custom endpoint */
  label?: string;
  vendor: string;
  status: ProviderStatus;
  /** human-readable hint: what to do next */
  detail?: string;
  /** a secret is stored for this provider */
  hasKey?: boolean;
  baseUrl?: string;
  models: ModelInfo[];
  defaultModel?: string;
  efforts?: Effort[];
  supportsTools: boolean;
  supportsReasoning: boolean;
  supportsWeb: boolean;
  /** engine can act on the computer (files, commands) */
  agentic: boolean;
  /** subscription usage windows reported by the engine (5-hour / weekly caps) */
  quota?: { label: string; usedPercent: number; resetsAt?: string }[];
}

export type Schedule =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "interval"; everyMin: number }
  | { kind: "cron"; expr: string };

export interface Routine {
  id: Id;
  agentId: Id;
  title: string;
  prompt: string;
  schedule: Schedule;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "error" | "running";
  nextRunAt?: number;
  runCount: number;
}

export type RoutineRunStatus = "ok" | "error" | "running" | "stopped";

export interface RoutineRun {
  id: Id;
  routineId: Id;
  title?: string;
  at: number;
  durationMs?: number;
  status: RoutineRunStatus;
  sessionId?: Id;
  messageId?: Id;
  error?: string;
  preview?: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "catalog" | "custom";
  installed: boolean;
  version?: string;
  author?: string;
  /** lucide icon name */
  icon?: string;
  /** instructions injected into the system prompt */
  body?: string;
}

export type Theme = "light" | "dark" | "system";

export interface Settings {
  theme: Theme;
  userBubbleColor: string;
  bubbleRadius: number;
  fontSize: "S" | "M" | "L";
  avatarMotion: boolean;
  avatarTexture: boolean;
  codeFontMono: boolean;
  sendOnEnter: boolean;
  defaultProviderId?: string;
  defaultModel?: string;
  language: "auto" | "ru" | "en";
}

export interface StateSnapshot {
  app: {
    name: string;
    version: string;
    platform: string;
    dataDir: string;
    /** origin that hosts generated artifacts (a different port, so their scripts stay away from the app) */
    artifactOrigin: string;
  };
  /** false until the first-run wizard has been completed (or skipped) */
  onboarded: boolean;
  agents: Agent[];
  sessions: Session[];
  activeRunBySession: Record<Id, RunInfo>;
  pendingApprovals: PendingApproval[];
  eventSeq: number;
  providers: ProviderInfo[];
  routines: Routine[];
  routineRuns: RoutineRun[];
  skills: Skill[];
  settings: Settings;
  usage: { today: number; month: number; inputTokens: number; outputTokens: number; runs: number };
}

export interface BranchOption {
  id: Id;
  /** short text of that version */
  preview: string;
  createdAt: number;
  status: MsgStatus;
  edited?: boolean;
}

/** Which versions of a message exist (edits and regenerations create siblings) and which one is shown. */
export interface BranchInfo {
  /** zero-based position of the visible version */
  index: number;
  total: number;
  options: BranchOption[];
}

export interface MessagesPage {
  session: Session;
  messages: Message[];
  /** by message id, only for messages that have sibling versions */
  branches: Record<Id, BranchInfo>;
}

export type ApiError = { error: { code: string; message: string } };
