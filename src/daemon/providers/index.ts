// Provider registry: detection, lookup and "which engine should answer for this agent".
import type { Agent, ModelSelection, ProviderInfo } from "../../shared/types.ts";
import { emit } from "../bus.ts";
import { getConfig } from "../store/config.ts";
import type { Provider } from "./types.ts";

let providers: Provider[] = [];
const infos = new Map<string, ProviderInfo>();

export function registerProviders(list: Provider[]): void {
  providers = list;
}

export function getProvider(id: string | undefined | null): Provider | undefined {
  return id ? providers.find((p) => p.def.id === id) : undefined;
}

export function allProviders(): Provider[] {
  return providers;
}

/** Last known statuses without touching the network or the CLIs. */
export function providerInfos(): ProviderInfo[] {
  const { providers: configs } = getConfig();
  return providers.map((p) => {
    const info = infos.get(p.def.id) ?? emptyInfo(p);
    const config = configs[p.def.id];
    return {
      ...info,
      ...(config?.baseUrl !== undefined ? { baseUrl: config.baseUrl || undefined } : {}),
      ...(config?.label !== undefined ? { label: config.label || undefined } : {}),
      ...(config?.model ? { defaultModel: config.model } : {}),
    };
  });
}

function emptyInfo(p: Provider): ProviderInfo {
  return {
    id: p.def.id,
    kind: p.def.kind,
    name: p.def.name,
    vendor: p.def.vendor,
    status: "checking",
    models: [],
    supportsTools: p.def.supportsTools,
    supportsReasoning: p.def.supportsReasoning,
    supportsWeb: p.def.supportsWeb,
    agentic: p.def.agentic,
  };
}

/** Asks every engine for its status. Safe to call again (re-check). */
export async function detectProviders(fresh = true, enabled?: ReadonlySet<string | undefined>): Promise<ProviderInfo[]> {
  await Promise.all(providers.map(async (p) => {
    if (enabled && !enabled.has(p.def.id)) {
      if (!infos.has(p.def.id)) infos.set(p.def.id, { ...emptyInfo(p), status: "unchecked" });
      return;
    }
    try {
      const detected = await p.detect(fresh);
      infos.set(p.def.id, { ...detected, quota: detected.quota ?? infos.get(p.def.id)?.quota });
    } catch (err) {
      const info = emptyInfo(p);
      info.status = "error";
      info.detail = err instanceof Error ? err.message : "Ошибка проверки";
      infos.set(p.def.id, info);
    }
  }));
  const list = providerInfos();
  emit({ type: "providers.changed" });
  return list;
}

export async function refreshProvider(id: string): Promise<ProviderInfo | undefined> {
  const p = getProvider(id);
  if (!p) return undefined;
  try {
    const old = infos.get(id);
    const fresh = await p.detect(true);
    infos.set(id, { ...fresh, quota: fresh.quota ?? old?.quota });
  } catch (err) {
    const info = emptyInfo(p);
    info.status = "error";
    info.detail = err instanceof Error ? err.message : "Ошибка проверки";
    infos.set(id, info);
  }
  emit({ type: "providers.changed" });
  return infos.get(id);
}

export function cachedInfo(id: string): ProviderInfo | undefined {
  return infos.get(id);
}

export function setQuota(id: string, windows: ProviderInfo["quota"]): void {
  const info = infos.get(id);
  if (info) {
    info.quota = [...new Map([...(info.quota ?? []), ...(windows ?? [])].map((w) => [w.label, w])).values()];
    emit({ type: "providers.changed" });
  }
}

export type Resolution =
  | { ok: true; provider: Provider; info: ProviderInfo; model: string }
  | { ok: false; reason: "none" | "unavailable"; providerId?: string; message: string };

const PRIORITY = ["claude-code", "codex", "gemini-cli", "anthropic", "openai", "google", "openrouter", "xai", "groq", "deepseek", "mistral", "ollama", "lmstudio", "custom", "mock"];

export function resolveSelection(selection: ModelSelection, textOnly = false): Resolution {
  const id = selection.providerId;
  const provider = getProvider(id);
  const info = infos.get(id);
  if (!provider || !info || info.status !== "ok") {
    return { ok: false, reason: "unavailable", providerId: id, message: info?.detail || `Движок «${id}» не подключён` };
  }
  if (textOnly && provider.def.agentic && provider.def.kind !== "mock") {
    return { ok: false, reason: "unavailable", providerId: id, message: "Для режима «Только чат» выберите текстовую модель в настройках агента" };
  }
  const model = selection.model || getConfig().providers[id]?.model || info.defaultModel || info.models[0]?.id || "";
  return { ok: true, provider, info, model };
}

export function quotaExhausted(info: ProviderInfo, now = Date.now()): boolean {
  return info.quota?.some((w) => w.usedPercent >= 100 && w.resetsAt && Date.parse(w.resetsAt) > now) ?? false;
}

/** Picks the engine for an agent. Text-only agents cannot inherit tools from the global default. */
export function resolveFor(agent: Agent): Resolution {
  const { settings } = getConfig();
  const textOnly = agent.accessMode === "chat";
  const wanted = agent.providerId || settings.defaultProviderId;
  if (wanted) {
    const selected = resolveSelection({ providerId: wanted, model: agent.model || (!agent.providerId ? settings.defaultModel : undefined) }, textOnly);
    if (selected.ok || agent.providerId || !textOnly) return selected;
  }
  for (const id of PRIORITY) {
    const selected = resolveSelection({ providerId: id, model: agent.model || settings.defaultModel }, textOnly);
    if (selected.ok) return selected;
  }
  if (!providers.length) return { ok: false, reason: "none", message: "Ни один движок моделей не зарегистрирован" };
  return { ok: false, reason: "none", message: textOnly ? "Подключите текстовую модель в разделе «Подключения»" : "Подключите модель: войдите в Claude Code или Codex либо добавьте API-ключ" };
}
