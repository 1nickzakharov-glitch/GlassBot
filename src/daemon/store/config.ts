// Non-secret settings and provider configuration: <data>/config.json. Secrets never live here.
import type { Settings } from "../../shared/types.ts";
import { emit } from "../bus.ts";
import { paths } from "../paths.ts";
import { readJsonSync, writeJsonSync } from "./json.ts";

export interface ProviderConfig {
  baseUrl?: string;
  model?: string;
  /** for user-defined OpenAI-compatible endpoints */
  label?: string;
}

export interface Config {
  settings: Settings;
  providers: Record<string, ProviderConfig>;
  port: number;
  onboardingDone: boolean;
  /** which bundled-starter version has been written; bump SEED_VERSION to ship new starters */
  seedVersion: number;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  userBubbleColor: "#11110f",
  bubbleRadius: 18,
  fontSize: "M",
  avatarMotion: true,
  avatarTexture: true,
  codeFontMono: false,
  sendOnEnter: true,
  language: "auto",
};

let config: Config = { settings: { ...DEFAULT_SETTINGS }, providers: {}, port: 4317, onboardingDone: false, seedVersion: 0 };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function loadConfig(): Config {
  const raw = readJsonSync<unknown>(paths.config(), null);
  if (!isObj(raw)) return config;
  const s = isObj(raw.settings) ? (raw.settings as Partial<Settings>) : {};
  config = {
    settings: { ...DEFAULT_SETTINGS, ...s },
    providers: isObj(raw.providers) ? (raw.providers as Config["providers"]) : {},
    port: typeof raw.port === "number" ? raw.port : 4317,
    onboardingDone: raw.onboardingDone === true,
    seedVersion: typeof raw.seedVersion === "number" ? raw.seedVersion : 0,
  };
  return config;
}

export function getConfig(): Config {
  return config;
}

export function saveConfig(): void {
  writeJsonSync(paths.config(), config);
}

const THEME: Settings["theme"][] = ["light", "dark", "system"];
const SIZES: Settings["fontSize"][] = ["S", "M", "L"];
const HEX = /^#[0-9a-f]{6}$/i;

export function updateSettings(patch: Record<string, unknown>): Settings {
  const s = config.settings;
  if (patch.theme !== undefined && THEME.includes(patch.theme as Settings["theme"])) s.theme = patch.theme as Settings["theme"];
  if (patch.fontSize !== undefined && SIZES.includes(patch.fontSize as Settings["fontSize"])) s.fontSize = patch.fontSize as Settings["fontSize"];
  if (patch.userBubbleColor !== undefined && typeof patch.userBubbleColor === "string" && HEX.test(patch.userBubbleColor)) s.userBubbleColor = patch.userBubbleColor;
  if (patch.bubbleRadius !== undefined && typeof patch.bubbleRadius === "number") s.bubbleRadius = Math.max(8, Math.min(28, Math.round(patch.bubbleRadius)));
  for (const k of ["avatarMotion", "avatarTexture", "codeFontMono", "sendOnEnter"] as const) {
    if (patch[k] !== undefined && typeof patch[k] === "boolean") (s as unknown as Record<string, unknown>)[k] = patch[k];
  }
  if (patch.language === "auto" || patch.language === "ru" || patch.language === "en") s.language = patch.language;
  if (patch.defaultProviderId !== undefined) {
    if (typeof patch.defaultProviderId === "string" && patch.defaultProviderId) s.defaultProviderId = patch.defaultProviderId;
    else delete s.defaultProviderId;
  }
  if (patch.defaultModel !== undefined) {
    if (typeof patch.defaultModel === "string" && patch.defaultModel) s.defaultModel = patch.defaultModel;
    else delete s.defaultModel;
  }
  saveConfig();
  emit({ type: "settings.changed", settings: { ...s } });
  return { ...s };
}

export function finishOnboarding(): void {
  config.onboardingDone = true;
  saveConfig();
}

export function getProviderConfig(id: string): ProviderConfig {
  return config.providers[id] ?? {};
}

export function setProviderConfig(id: string, patch: Partial<ProviderConfig>): void {
  const cur = config.providers[id] ?? {};
  const next: ProviderConfig = { ...cur };
  for (const k of ["baseUrl", "model", "label"] as const) {
    const v = patch[k];
    if (v === undefined) continue;
    if (v === "" || v === null) delete next[k];
    else next[k] = String(v).slice(0, 500);
  }
  config.providers[id] = next;
  saveConfig();
}
