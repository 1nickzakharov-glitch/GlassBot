// Bundles the UI to disk (for publishing and for `npm run build` checks).
// The daemon itself bundles in memory at start — see src/daemon/ui-build.ts.
import { mkdir, writeFile } from "node:fs/promises";
import { buildUi } from "../src/daemon/ui-build.ts";

const out = new URL("../dist/ui/", import.meta.url);
const ui = await buildUi({ dev: false });
const bundle = ui.get();
await mkdir(out, { recursive: true });
await writeFile(new URL(bundle.jsName, out), bundle.js);
await writeFile(new URL(bundle.cssName, out), bundle.css);
for (const [name, bytes] of bundle.chunks) await writeFile(new URL(name, out), bytes);
await ui.stop();
console.log(`ui: ${bundle.jsName} (${(bundle.js.length / 1024).toFixed(0)} KB), ${bundle.cssName} (${(bundle.css.length / 1024).toFixed(0)} KB), lazy chunks: ${[...bundle.chunks.values()].map((b) => Math.round(b.length / 1024) + " KB").join(", ")}`);
