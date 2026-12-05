import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this check through npm run check:package");

const root = await mkdtemp(join(tmpdir(), "glasshouse-pack-"));
const data = join(root, "data");
const runFile = join(data, "run.json");
const model = "package-smoke";
const prompt = "Test streaming";
const answer = "Streaming works.";
const interruptedPrompt = "Truncate the stream";
const openPrompt = "Keep the transport open after the terminator";
let requests = 0;
let child;
let exited;
let startupOutput = "";

const fixture = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.end(JSON.stringify({ data: [{ id: model }] }));
    return;
  }
  if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
    res.statusCode = 404;
    res.end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const textRequested = request.messages.findLast((item) => item.role === "user")?.content;
  if (request.model !== model || ![prompt, interruptedPrompt, openPrompt].includes(textRequested)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: { message: "Unexpected completion request" } }));
    return;
  }
  requests++;
  res.writeHead(200, { "Content-Type": "text/event-stream", "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "75" });
  for (const text of ["Streaming ", "works."]) {
    res.write("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n");
    await delay(20);
  }
  if (textRequested === interruptedPrompt) { res.end(); return; }
  res.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 5 } }) + "\n\ndata: [DONE]\n\n");
  if (textRequested !== openPrompt) res.end();
});
const readRun = () => readFile(runFile, "utf8").then(JSON.parse, () => undefined);
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`Installed app exited while waiting for ${label}\n${startupOutput}`);
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}\n${startupOutput}`);
}

try {
  const archive = execFileSync(process.execPath, [npm, "pack", "--pack-destination", root, "--loglevel", "silent"], { encoding: "utf8" }).trim().split(/\r?\n/).at(-1);
  execFileSync(process.execPath, [npm, "install", "--prefix", root, "--no-audit", "--no-fund", join(root, archive)], { stdio: "inherit" });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const entry = join(root, "node_modules", "glassbot", "bin", "glasshouse.mjs");
  child = spawn(process.execPath, [entry, "--no-open", "--port", "45191", "--data-dir", data], {
    // Force the local HTTP fixture and avoid calling installed provider CLIs.
    env: { ...process.env, PATH: "", GLASSHOUSE_LANG: "en" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  exited = once(child, "exit");
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => { startupOutput += part; });

  const run = await waitFor(readRun, "production startup");
  async function api(method, path, body) {
    const response = await fetch(run.url + "/api" + path, {
      method,
      headers: { "x-glasshouse-request": "1", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  }
  assert.equal((await api("GET", "/health")).app, "glasshouse");
  const page = await (await fetch(run.url)).text();
  const assets = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
  assert.equal(assets.length, 2);
  for (const [, url] of assets) {
    const response = await fetch(run.url + url);
    assert.ok(response.ok);
    assert.ok((await response.arrayBuffer()).byteLength > 1024);
  }

  const baseUrl = `http://127.0.0.1:${fixture.address().port}/v1`;
  await api("PUT", "/providers/ollama/config", { baseUrl, model });
  await waitFor(async () => (await api("POST", "/providers/ollama/refresh", {})).status === "ok", "model discovery");
  const agent = await api("POST", "/agents", { name: "Release smoke", providerId: "ollama", model, accessMode: "chat" });
  const { session } = await api("POST", "/sessions", { kind: "chat", agentId: agent.id });
  async function send(text) {
    await api("POST", `/sessions/${session.id}/messages`, { text });
    return waitFor(async () => {
      const { messages } = await api("GET", `/sessions/${session.id}/messages`);
      const last = messages.at(-1);
      return last?.role === "assistant" && last.status !== "streaming" && last;
    }, `the answer to "${text}"`);
  }
  const response = await send(prompt);
  assert.equal(response.status, "done", JSON.stringify(response));
  assert.ok(JSON.stringify(response.parts).includes(answer));
  const incomplete = await send(interruptedPrompt);
  assert.equal(incomplete.status, "error");
  assert.equal(incomplete.error?.code, "stream");
  assert.ok(JSON.stringify(incomplete.parts).includes(answer), "Partial output is retained");
  assert.equal((await send(openPrompt)).status, "done");
  assert.equal((await api("GET", "/providers")).find((p) => p.id === "ollama").quota[0].usedPercent, 25);
  assert.equal(requests, 3);
  console.log(`Package smoke passed on ${process.platform}, Node ${process.version}: launcher, UI assets, streaming, disconnects and quotas.`);
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const run = await readRun();
    try {
      if (run?.pid) process.kill(run.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch (err) {
      if (err.code !== "ESRCH") throw err;
    }
    await exited;
  }
  fixture.closeAllConnections?.();
  fixture.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
