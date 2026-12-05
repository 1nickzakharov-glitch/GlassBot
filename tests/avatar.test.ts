// src/shared/avatar.ts: deterministic identity, geometry tables and colour helpers.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_PALETTE,
  avatarEyes,
  SHAPE_PATHS,
  codeGrid,
  hashString,
  hexToRgb,
  identityFromName,
  inkOn,
  isAvatarShape,
  isPaletteColor,
  normalizeAvatarShape,
  randomVisual,
  relativeLuminance,
  tint,
} from "../src/shared/avatar.ts";
import { AVATAR_SHAPES, type AvatarShape } from "../src/shared/types.ts";

const shapes: readonly string[] = AVATAR_SHAPES;
const palette: readonly string[] = AGENT_PALETTE;

test("identityFromName: deterministic and independent of case and surrounding spaces", () => {
  for (const name of ["Ассистент", "Nick", "исследователь", "a", "😀"]) {
    const a = identityFromName(name);
    const b = identityFromName(name);
    assert.deepEqual(a, b, name);
    assert.deepEqual(identityFromName(`  ${name.toUpperCase()}  `), a, `${name}: case and trim do not change the identity`);
  }
  // different names spread over the whole shape set
  const seen = new Set<AvatarShape>();
  for (let i = 0; i < 60; i++) seen.add(identityFromName(`agent-${i}`).shape);
  assert.equal(seen.size, AVATAR_SHAPES.length);
});

test("identityFromName: returns a valid shape, a palette colour and the seed it derives them from", () => {
  const { shape, color, seed } = identityFromName("Анна");
  assert.ok(shapes.includes(shape), shape);
  assert.ok(palette.includes(color), color);
  assert.equal(seed, hashString("анна"));
  // the palette has no duplicates, so the colour is a real choice
  assert.equal(new Set(palette).size, palette.length);
});

test("identityFromName: an empty name falls back to the generic identity", () => {
  assert.deepEqual(identityFromName(""), identityFromName("agent"));
  assert.deepEqual(identityFromName("   "), identityFromName("agent"));
});

test("randomVisual: always a valid shape and palette colour", () => {
  const seenShapes = new Set<string>();
  const seenColors = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const v = randomVisual();
    assert.deepEqual(Object.keys(v).sort(), ["color", "shape"]);
    assert.ok(shapes.includes(v.shape), v.shape);
    assert.ok(palette.includes(v.color), v.color);
    assert.ok(isAvatarShape(v.shape));
    assert.ok(isPaletteColor(v.color));
    seenShapes.add(v.shape);
    seenColors.add(v.color);
  }
  // with 200 draws every shape and colour shows up (the chance of a miss is < 1e-9)
  assert.equal(seenShapes.size, shapes.length);
  assert.equal(seenColors.size, palette.length);
});

test("isAvatarShape / isPaletteColor: reject everything else", () => {
  for (const bad of ["square", "", undefined, null, 7, {}, "CIRCLE"]) assert.equal(isAvatarShape(bad), false, String(bad));
  for (const bad of ["#f0a13b", "#F0A13A", "red", "", undefined, null, 7, {}]) assert.equal(isPaletteColor(bad), false, String(bad));
});

test("the shape picker contains four soft profiles and older shape names can still be read", () => {
  assert.deepEqual(AVATAR_SHAPES, ["circle", "triangle", "squircle", "diamond"]);
  assert.deepEqual(Object.keys(SHAPE_PATHS), [...shapes]);
  assert.deepEqual(["star", "hexagon", "flower", "unknown"].map(normalizeAvatarShape), [
    "triangle", "triangle", "circle", undefined,
  ]);
});

test("SHAPE_PATHS: every outline is a non-empty SVG path", () => {
  for (const shape of shapes) {
    const d = SHAPE_PATHS[shape as AvatarShape];
    assert.equal(typeof d, "string", shape);
    assert.ok(d.length > 20, `${shape}: path is too short to draw anything`);
    assert.ok(/^M/.test(d), `${shape}: a path starts with a move`);
    assert.ok(d.endsWith("Z"), `${shape}: the outline is closed`);
    assert.ok(!/NaN|undefined|Infinity/.test(d), `${shape}: path contains a non-number`);
  }
  // every outline is distinct
  assert.equal(new Set(Object.values(SHAPE_PATHS)).size, shapes.length);
});

test("gaze poses are asymmetric, clearly off-centre and can face either side", () => {
  for (const shape of AVATAR_SHAPES) {
    const offsets = [];
    for (const seed of [0, 64, 128, 192]) {
      const [near, far] = avatarEyes(shape, seed);
      assert.ok(near!.width > far!.width && near!.height > far!.height);
      const offset = (near!.x + far!.x) / 2 - 24;
      offsets.push(offset);
      assert.ok(Math.abs(offset) > 5);
      for (const {x, y, width, height, angle} of [near!, far!]) {
        assert.ok(x - width > 0 && x + width < 48 && y - height / 2 > 0 && y + height / 2 < 48);
        assert.equal(Math.sign(angle), -Math.sign(offset));
      }
    }
    assert.ok(offsets.some((offset) => offset < 0) && offsets.some((offset) => offset > 0));
  }
});

/* the texture vocabulary; mirrors the private TOKENS list in avatar.ts */
const TOKENS = new Set([
  "fn", "{}", "01", "=>", "let", "git", "[i]", "<>", "##", "run", "npm", "req",
  "200", "async", "try", "EOF", "a[i]", "if", "ok", "::", "|>", "0x1F", "ret", "λ",
  "cd", "ls", "api", "res", "…", "end", "use", "π", "Δt", "<=", "!=", "&&", "||",
]);

test("codeGrid: the requested size, filled only with tokens or blanks", () => {
  for (const [cols, rows] of [[1, 1], [12, 30], [40, 40]] as const) {
    const grid = codeGrid(7, cols, rows);
    assert.equal(grid.length, cols);
    for (const col of grid) {
      assert.equal(col.length, rows);
      for (const cell of col) assert.ok(cell === "" || TOKENS.has(cell), `unknown cell ${JSON.stringify(cell)}`);
    }
  }
});

test("codeGrid: deterministic per seed, different across seeds, mixed tokens and blanks", () => {
  assert.deepEqual(codeGrid(42, 24, 24), codeGrid(42, 24, 24));
  assert.notDeepEqual(codeGrid(42, 24, 24), codeGrid(43, 24, 24));
  // seed 0 is folded onto the fallback seed
  assert.deepEqual(codeGrid(0, 8, 8), codeGrid(1, 8, 8));

  const cells = codeGrid(99, 40, 40).flat();
  const used = new Set(cells.filter(Boolean));
  assert.ok(used.size >= 30, `only ${used.size} distinct tokens in 1600 cells`);
  assert.ok(cells.some((c) => c === ""), "a texture without blanks would be unreadable");
  assert.ok(cells.some((c) => c !== ""));
});

test("codeGrid: an empty grid is empty", () => {
  assert.deepEqual(codeGrid(5, 0, 10), []);
  assert.deepEqual(codeGrid(5, 3, 0).map((col) => col.length), [0, 0, 0]);
});

test("inkOn: dark eyes on bright fills, white eyes on dark ones", () => {
  assert.equal(inkOn("#f0a13a"), "#15151f");
  assert.equal(inkOn("#11110f"), "#ffffff");
  assert.equal(inkOn("#ffffff"), "#15151f");
  assert.equal(inkOn("#000000"), "#ffffff");
  // the rule is a luminance threshold
  for (const hex of [...palette, "#808080", "#010101"]) {
    assert.equal(inkOn(hex), relativeLuminance(hex) > 0.2 ? "#15151f" : "#ffffff", hex);
  }
});

test("relativeLuminance / hexToRgb", () => {
  assert.deepEqual(hexToRgb("#f0a13a"), [240, 161, 58]);
  assert.deepEqual(hexToRgb("#fff"), [255, 255, 255]);
  assert.equal(relativeLuminance("#000000"), 0);
  assert.ok(Math.abs(relativeLuminance("#ffffff") - 1) < 1e-9);
  assert.ok(relativeLuminance("#3c81f6") < relativeLuminance("#f0a13a"));
});

test("tint: `rgba(r, g, b, a)`", () => {
  assert.equal(tint("#f0a13a", 0.5), "rgba(240, 161, 58, 0.5)");
  assert.equal(tint("#11110f", 0.12), "rgba(17, 17, 15, 0.12)");
  assert.equal(tint("#fff", 1), "rgba(255, 255, 255, 1)");
  assert.equal(tint("#2f9fe6", 0), "rgba(47, 159, 230, 0)");
  for (const hex of palette) {
    assert.match(tint(hex, 0.3), /^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (0|1|0\.\d+)\)$/);
  }
});
