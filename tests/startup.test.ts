import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { freePort } from "../src/daemon/server.ts";
import { readJsonSync } from "../src/daemon/store/json.ts";
import { removeDir, waitFor } from "./helpers.ts";

const entry = fileURLToPath(new URL("../src/daemon/index.ts", import.meta.url));

test("startup reuses the data directory and keeps separate profiles isolated on a port collision", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "glasshouse-startup-"));
  const children: ChildProcess[] = [];
  t.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }));
    await removeDir(root);
  });

  const preferred = await freePort(45400);
  const launch = (port: number, dir: string) => {
    const child = spawn(process.execPath, [entry, "--mock", "--no-open", "--port", String(port), "--data-dir", dir], { stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let output = "";
    child.stdout.on("data", (part: Buffer) => { output += part.toString(); });
    child.stderr.on("data", (part: Buffer) => { output += part.toString(); });
    return { child, output: () => output, exit: once(child, "exit") };
  };
  const run = (dir: string) => readJsonSync<{ pid: number; port: number; url: string } | null>(join(dir, "run.json"), null);
  const firstDir = join(root, "first");
  const first = launch(preferred, firstDir);
  const same = launch(preferred + 10, firstDir);
  await waitFor(() => Boolean(run(firstDir)), 8000, "the first profile to start");
  const firstRun = run(firstDir)!;
  const duplicate = firstRun.pid === first.child.pid ? same : first;
  assert.equal((await duplicate.exit)[0], 0, duplicate.output());
  assert.match(duplicate.output(), /уже запущен/);

  const otherDir = join(root, "other");
  const other = launch(firstRun.port, otherDir);
  await waitFor(() => Boolean(run(otherDir)), 8000, "a second profile to start independently");
  const otherRun = run(otherDir)!;
  assert.equal(otherRun.pid, other.child.pid);
  assert.notEqual(otherRun.port, firstRun.port);
  assert.equal((await (await fetch(otherRun.url + "/api/state")).json()).app.dataDir, otherDir);
});
