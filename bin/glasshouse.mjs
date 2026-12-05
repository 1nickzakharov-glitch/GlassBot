#!/usr/bin/env node
// Launch the packaged daemon, or the TypeScript source in an unbuilt checkout.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (!process.features.typescript) {
  console.error(`GlassBot needs Node.js 22.18 or newer. Current: ${process.version}`);
  process.exit(1);
}
const built = new URL("../dist/daemon.mjs", import.meta.url);
const entry = fileURLToPath(existsSync(built) ? built : new URL("../src/daemon/index.ts", import.meta.url));
const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
