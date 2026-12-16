// The agent face: a soft shape with a sidelong gaze, filled with a faint "made of code" texture.
// Animation (blink, look-around, scrolling texture) follows the user's motion setting.
import { useMemo, useRef } from "preact/hooks";
import type { CSSProperties } from "preact";
import { codeGrid, hashString, inkOn, normalizeAvatarShape, SHAPE_PATHS, avatarEyes } from "../../shared/avatar.ts";
import type { AgentVisual, AvatarShape } from "../../shared/types.ts";
import { t } from "../lib/i18n.ts";
import { isDark } from "../state/store.ts";

interface Props {
  visual: AgentVisual;
  size?: number;
  collectible?: boolean;
  /** the agent is working: eyes look around, the texture scrolls */
  live?: boolean;
  /** a background-colored outline that separates stacked faces */
  ring?: boolean;
  class?: string;
  style?: CSSProperties;
  title?: string;
}

const COLS = 4;
const ROWS = 6;
const ROW_H = 4.8;
const COL_W = 10.6;

let seq = 0;

const SHAPE_LABELS: Record<AvatarShape, [string, string]> = {
  circle: ["Circle", "Круг"],
  triangle: ["Rounded triangle", "Скруглённый треугольник"],
  squircle: ["Rounded square", "Скруглённый квадрат"],
  diamond: ["Rounded diamond", "Скруглённый ромб"],
};

export function avatarShapeLabel(shape: AvatarShape): string {
  return t(...SHAPE_LABELS[shape]);
}

export function Avatar({ visual, size = 28, collectible = false, live = false, ring = false, class: cls, style, title }: Props) {
  const id = useRef(0);
  if (!id.current) id.current = ++seq;
  const clip = `gh-av-${id.current}`;

  const shape = normalizeAvatarShape(visual.shape) ?? "circle";
  const path = SHAPE_PATHS[shape];
  const ink = inkOn(visual.color);
  const seed = hashString(`${shape}:${visual.color}`);
  const eyes = avatarEyes(shape, seed);
  const showTexture = size >= 36 && !collectible;
  const grid = useMemo(() => showTexture ? codeGrid(seed, COLS, ROWS * 2) : null, [seed, showTexture]);
  const delay = (seed % 38) / 10;

  return (
    <svg
      class={`avatar${live ? " is-live" : ""}${cls ? ` ${cls}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role={title ? "img" : undefined}
      aria-label={title}
      style={{ flex: "none", overflow: "visible", ...style }}
    >
      <defs>
        <clipPath id={clip}>
          <path d={path} />
        </clipPath>
        <linearGradient id={`${clip}-g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#ffffff" stop-opacity={isDark() ? 0.1 : 0.2} />
          <stop offset="0.55" stop-color="#ffffff" stop-opacity="0" />
        </linearGradient>
        {collectible ? <>
          <radialGradient id={`${clip}-material`} cx=".32" cy=".2" r=".88">
            <stop offset="0" stop-color="#fff" stop-opacity=".83" />
            <stop offset=".29" stop-color={visual.color} stop-opacity=".46" />
            <stop offset=".63" stop-color={visual.color} stop-opacity=".08" />
            <stop offset="1" stop-color="#070816" stop-opacity=".81" />
          </radialGradient>
          <linearGradient id={`${clip}-rim`} x1="0" y1="0" x2=".87" y2="1">
            <stop offset="0" stop-color="#fff" stop-opacity=".83" />
            <stop offset=".36" stop-color="#fff" stop-opacity=".14" />
            <stop offset=".7" stop-color="#373755" stop-opacity=".08" />
            <stop offset="1" stop-color="#c3f1ff" stop-opacity=".76" />
          </linearGradient>
        </> : null}
      </defs>
      <g key={shape} class="av-pop">
        {ring ? <path d={path} fill="none" stroke="var(--avatar-ring, var(--surface))" stroke-width="4" /> : null}
        <path d={path} fill={visual.color} />
        <g clip-path={`url(#${clip})`}>
          {grid ? (
            <g class="av-tx" fill={ink} opacity="0.12" font-size="3.7" font-family="var(--font)" font-weight="600" letter-spacing="0.1">
              {grid.flatMap((col, c) =>
                col.map((token, r) => (token ? <text key={`${c}-${r}`} x={2.4 + c * COL_W} y={4.6 + r * ROW_H}>{token}</text> : null)),
              )}
            </g>
          ) : null}
          <rect width="48" height="48" fill={`url(#${clip}-g)`} />
        </g>
        {collectible ? <path d={path} fill={`url(#${clip}-material)`} stroke={`url(#${clip}-rim)`} stroke-width=".65" /> : null}
        <g class="av-face">
          <g class="av-eyes" style={{ animationDelay: `${delay}s` }}>
            {eyes.map(({ x, y, width, height, angle }) => (
              <rect key={width} x={x - width / 2} y={y - height / 2} width={width} height={height}
                rx={width / 2} fill="#fff" transform={`rotate(${angle} ${x} ${y})`} />
            ))}
          </g>
        </g>
      </g>
    </svg>
  );
}

/** Two or three member faces overlapping, for rooms and group rows. */
export function AvatarStack({ visuals, size = 28, class: cls }: { visuals: AgentVisual[]; size?: number; class?: string }) {
  const shown = visuals.slice(0, 3);
  const overlap = Math.round(size * 0.34);
  const width = size + Math.max(0, shown.length - 1) * (size - overlap);
  return (
    <span class={`avatar-stack${cls ? ` ${cls}` : ""}`} style={{ width: width + "px", height: size + "px" }}>
      {shown.map((v, i) => (
        <span key={`${v.shape}-${v.color}-${i}`} class="avatar-stack-item" style={{ left: i * (size - overlap) + "px", zIndex: shown.length - i }}>
          <Avatar visual={v} size={size} ring={i > 0} />
        </span>
      ))}
    </span>
  );
}
