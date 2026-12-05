import { cardFinish, type CardFinish, type CardPreview } from "../../shared/types.ts";

export const CARD_WIDTH = 768;
export const CARD_HEIGHT = 1008;

const MATERIALS = {
  chrome: { surface: "#151922", ink: "#f8fbff", quiet: "#aab5c8", dark: "#465363", halo: "#3c6587", specular: "#ffffff", hot: "#b2d5fa", font: 'system-ui, sans-serif' },
  obsidian: { surface: "#101016", ink: "#fdf8fc", quiet: "#b4a4bc", dark: "#33263a", halo: "#602844", specular: "#fbd7dc", hot: "#b56adc", font: 'system-ui, sans-serif' },
} satisfies Record<CardFinish, Record<string, string>>;

function pixelImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

function block(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, paint: string | CanvasGradient): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = paint;
  ctx.fill();
}

function rim(ctx: CanvasRenderingContext2D, finish: CardFinish, tier: number): CanvasGradient {
  const m = MATERIALS[finish];
  const metal = ctx.createLinearGradient(50, 100, 550, 930);
  metal.addColorStop(0, m.dark);
  metal.addColorStop(.14, m.specular);
  metal.addColorStop(.32, finish === "obsidian" ? "#cf8090" : "#94d7fa");
  metal.addColorStop(.43, m.dark);
  metal.addColorStop(.58, tier ? "#f1a4db" : m.hot);
  metal.addColorStop(.68, m.specular);
  metal.addColorStop(.84, finish === "obsidian" ? "#bc8174" : "#8cb7bf");
  metal.addColorStop(1, m.dark);
  return metal;
}

// A deterministic mineral texture. The coarse field gives the material depth;
// the fine field keeps it from looking like a flat gradient at export size.
function texture(ctx: CanvasRenderingContext2D, finish: CardFinish): void {
  const material = MATERIALS[finish];
  const lamp = ctx.createRadialGradient(350, 315, 32, 360, 358, 480);
  lamp.addColorStop(0, material.halo);
  lamp.addColorStop(.63, material.halo + "5c");
  lamp.addColorStop(1, material.surface);
  ctx.fillStyle = lamp;
  ctx.fillRect(12, 96, CARD_WIDTH - 24, 584);

  const grain = document.createElement("canvas");
  grain.width = 384;
  grain.height = 292;
  const ink = grain.getContext("2d")!;
  const pixels = ink.createImageData(grain.width, grain.height);
  let seed = 19617;
  for (let y = 0; y < grain.height; y++) {
    for (let x = 0; x < grain.width; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const speck = seed / 4294967296 - .5;
      const flow = Math.sin(x * .024 + Math.sin(y * .026) * 1.8) +
        Math.sin(y * .038 + x * .014 + Math.sin(x * .035 - y * .016) * 1.6);
      const folds = Math.sin(x * .011 - y * .018 + flow * .81);
      const smoke = Math.sin(x * .018 - y * .024 + flow * 1.65);
      const value = finish === "obsidian"
        ? smoke * Math.abs(smoke) * .68 + flow * .14 + speck * .28
        : flow * .32 + folds * .26 + speck * .65;
      const i = (y * grain.width + x) * 4;
      const pale = value > 0;
      pixels.data[i] = pale ? (finish === "obsidian" ? 241 : 188) : 8;
      pixels.data[i + 1] = pale ? (finish === "chrome" ? 211 : 163) : 10;
      pixels.data[i + 2] = pale ? 247 : 21;
      pixels.data[i + 3] = Math.abs(value) * 62;
    }
  }
  ink.putImageData(pixels, 0, 0);
  ctx.drawImage(grain, 12, 96, CARD_WIDTH - 24, 584);
}

function lacquer(ctx: CanvasRenderingContext2D, finish: CardFinish): void {
  const reflection = ctx.createLinearGradient(162, 60, 574, 811);
  reflection.addColorStop(0, "#ffffff00");
  reflection.addColorStop(.22, "#ffffff07");
  reflection.addColorStop(.34, finish === "obsidian" ? "#f6d7ff34" : "#d9eaff34");
  reflection.addColorStop(.39, "#ffffff18");
  reflection.addColorStop(.59, "#ffffff00");
  reflection.addColorStop(1, "#ffffff00");
  ctx.fillStyle = reflection;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

function linesFor(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function fit(ctx: CanvasRenderingContext2D, text: string, width: number, limit: number): string[] {
  const lines = linesFor(ctx, text, width);
  if (lines.length <= limit) return lines;
  let last = lines[limit - 1]!;
  while (last.length > 0 && ctx.measureText(last + "…").width > width) last = last.slice(0, -1);
  return [...lines.slice(0, limit - 1), last + "…"];
}

export async function renderCardArtwork(card: CardPreview, portrait: SVGSVGElement, qrSrc?: string): Promise<string> {
  const finish = cardFinish(card.finish);
  const m = MATERIALS[finish];
  const tier = card.foil ?? 0;
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");

  const avatar = portrait.cloneNode(true) as SVGSVGElement;
  avatar.removeAttribute("style");
  const source = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(avatar));
  const [face, qr] = await Promise.all([pixelImage(source), qrSrc ? pixelImage(qrSrc) : undefined]);

  block(ctx, 0, 0, CARD_WIDTH, CARD_HEIGHT, 47, rim(ctx, finish, tier));
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(12, 12, CARD_WIDTH - 24, CARD_HEIGHT - 24, 37);
  ctx.clip();
  ctx.fillStyle = m.surface;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  texture(ctx, finish);

  const lens = ctx.createRadialGradient(304, 237, 2, 373, 349, 247);
  lens.addColorStop(0, m.specular + "17");
  lens.addColorStop(.76, m.hot + "0f");
  lens.addColorStop(1, m.specular + "00");
  ctx.fillStyle = lens;
  ctx.beginPath();
  ctx.arc(384, 350, 235, 0, 2 * Math.PI);
  ctx.fill();

  ctx.shadowBlur = 47;
  ctx.shadowColor = "#060914b5";
  ctx.shadowOffsetY = 18;
  ctx.drawImage(face, 195, 157, 378, 378);
  ctx.shadowBlur = ctx.shadowOffsetY = 0;

  ctx.fillStyle = m.ink;
  ctx.font = '630 26px system-ui, sans-serif';
  ctx.fillText("GlassBot", 47, 72);
  ctx.fillStyle = m.specular + "63";
  ctx.fillRect(47, 94, 674, 1);
  ctx.fillStyle = m.surface;
  ctx.fillRect(0, 680, CARD_WIDTH, 328);
  ctx.fillStyle = m.quiet + "66";
  ctx.fillRect(47, 680, 674, 1);

  const width = qr ? 442 : 660;
  let size = 54;
  ctx.font = `600 ${size}px ${m.font}`;
  while (size > 43 && linesFor(ctx, card.name, width).length > 2) {
    size -= 3;
    ctx.font = `600 ${size}px ${m.font}`;
  }
  const names = fit(ctx, card.name, width, 2);
  ctx.fillStyle = m.ink;
  names.forEach((name, index) => ctx.fillText(name, 47, 754 + index * (size + 2), width));
  ctx.fillStyle = m.quiet;
  ctx.font = "400 28px system-ui, sans-serif";
  const roleY = 801 + (names.length - 1) * (size + 1);
  fit(ctx, card.role, width, 2).forEach((line, index) => ctx.fillText(line, 48, roleY + index * 34, width));
  if (card.number) {
    ctx.font = "500 21px ui-monospace, monospace";
    ctx.fillText(`№ ${card.number}`, 49, 952);
  }

  lacquer(ctx, finish);

  if (qr) {
    const matrix = qr.width / 4;
    const size = matrix * Math.max(3, Math.floor(184 / matrix));
    const x = 718 - size;
    const y = 948 - size;
    block(ctx, x - 6, y - 6, size + 12, size + 12, 10, "#fff");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(qr, x, y, size, size);
  }
  ctx.restore();
  return canvas.toDataURL("image/png");
}
