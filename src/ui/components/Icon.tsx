// Vendored lucide icons (ISC) rendered as inline SVG with one consistent stroke.
import { h } from "preact";
import type { ComponentChildren, VNode } from "preact";
import { ICONS, type IconName } from "./icons.generated.ts";

export type { IconName };
/** Accepts both a known icon name and any string (unknown names render nothing). */
export type IconLike = IconName | string;

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(ICONS, name);
}

export function Icon({ name, size = 16, stroke = 1.75, class: cls, style }: { name: IconLike; size?: number; stroke?: number; class?: string; style?: Record<string, string | number> }) {
  const nodes = (ICONS as Record<string, [string, Record<string, string>][] | undefined>)[name];
  if (!nodes) return null;
  return (
    <svg
      class={cls}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={stroke}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      style={{ flex: "none", ...style }}
    >
      {nodes.map(([tag, attrs], i) => h(tag, { ...attrs, key: i }))}
    </svg>
  ) as VNode;
}

/** App mark: a glass house with two eyes — the agents that live inside. */
export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/brand.webp" width={size} height={size} alt="" class="logo" style={{ objectFit: "contain" }} /> as VNode;
}

export type { ComponentChildren };
