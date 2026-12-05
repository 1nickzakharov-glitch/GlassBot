import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { freePort } from "../src/daemon/server.ts";
import { readJsonSync } from "../src/daemon/store/json.ts";
import type { Routine, RoutineRun } from "../src/shared/types.ts";
import { api, removeDir, waitFor } from "./helpers.ts";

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

test("graceful shutdown stores the interrupted run and its chat before exiting", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "glassbot-shutdown-"));
  const child = spawn(process.execPath, [entry, "--mock", "--no-open", "--port", "45422", "--data-dir", dir], { stdio: "ignore" });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await exited;
    }
    await removeDir(dir);
  });
  const runFile = () => readJsonSync<{ port: number } | null>(join(dir, "run.json"), null);
  await waitFor(() => Boolean(runFile()), 8000, "the daemon to start");
  const port = runFile()!.port;
  await waitFor(async () => {
    const list = await api<Array<{ id: string; status: string }>>(port, "GET", "/api/providers");
    return list.body.some((provider) => provider.id === "mock" && provider.status === "ok");
  }, 8000, "the mock provider");
  const created = await api<Routine>(port, "POST", "/api/routines", {
    agentId: "agent_assistant", title: "Shutdown test", prompt: "A scheduled report", schedule: { kind: "interval", everyMin: 15 },
  });
  assert.equal(created.status, 200);
  const run = await api<RoutineRun>(port, "POST", `/api/routines/${created.body.id}/run`, {});
  assert.equal(run.body.status, "running");
  assert.ok(run.body.sessionId);

  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  const journal = readJsonSync<{ runs: RoutineRun[] } | null>(join(dir, "routines.json"), null);
  const saved = journal?.runs.find((item) => item.id === run.body.id);
  assert.equal(saved?.status, "stopped");
  assert.ok(saved?.messageId);
  const log = await readFile(join(dir, "sessions", run.body.sessionId + ".jsonl"), "utf8");
  const lastStatus = log.trim().split("\n").map((line) => JSON.parse(line))
    .filter((op) => op.op === "patch" && op.id === saved.messageId && op.p.status).at(-1);
  assert.equal(lastStatus?.p.status, "stopped");
});
