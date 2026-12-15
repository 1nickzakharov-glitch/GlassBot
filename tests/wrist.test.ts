import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bootDaemon, registerOfflineProviders, removeDir, waitFor } from "./helpers.ts";
import { accept } from "../src/daemon/wrist.ts";
import { flushSessions, listSessions, threadOf } from "../src/daemon/store/sessions.ts";

test("watch: notes stay private, retries do not replay commands", async t => {
  const root = await bootDaemon();
  t.after(async () => { await flushSessions(); await removeDir(root); });
  await registerOfflineProviders();
  const agent = "agent_assistant";
  assert.throws(() => accept(root, agent, "../escape", "note", "bad"));
  assert.throws(() => accept(root, agent, randomUUID(), "audio", "bad", "123"));
  const note = randomUUID();
  assert.equal(accept(root, agent, note, "note", "private").state, "done");
  assert.throws(() => accept(root, agent, note, "ask", "command"));
  assert.equal(listSessions().length, 0);
  const id = randomUUID();
  const send = () => accept(root, agent, id, "ask", "hello");
  assert.equal(send().state, "running");
  await waitFor(() => send().state === "done");
  assert.ok(send().result);
  assert.equal(threadOf(listSessions()[0]!.id).length, 2);
});

import { request } from "node:https";
import { once } from "node:events";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { wristServer } from "../src/daemon/wrist.ts";

test("watch TLS: reject wrong credential and browser origins, accept paired note", async t => {
  const root = await bootDaemon();
  const server = wristServer("127.0.0.1", "agent_assistant", 0, false);
  t.after(async () => { server.close(); await removeDir(root); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const folder = join(root, "watch");
  const token = readFileSync(join(folder, readdirSync(folder).find(f => f.startsWith("secret-"))!), "utf8");
  const send = (secret: string, headers = {}, data = {}) => new Promise<number | undefined>((resolve, reject) => {
    const req = request({ host:"127.0.0.1", port:address.port, path:"/capture", method:"POST",
      ca:readFileSync(join(folder,"cert.pem")), servername:"GlassBot",
      headers:{ authorization:"Bearer " + secret, ...headers } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
    req.on("error", reject);
    req.end(JSON.stringify({id:randomUUID(), kind:"note", text:"TLS", ...data}));
  });
  assert.equal(await send("wrong"),403);
  assert.equal(await send(token, {origin:"https://example.org"}),403);
  assert.equal(await send(token),200);
  assert.equal(await send(token, {}, {kind:"interface",method:"GET",path:"/api/state"}),403);
});

import { companion } from "../src/daemon/companion.ts";
test("companion scopes history and keeps a retry in the selected agent and thread", async t => {
  const root = await bootDaemon();
  t.after(async () => { await flushSessions(); await removeDir(root); });
  await registerOfflineProviders();
  const agent = "agent_writer", other = "agent_engineer";
  const scope = [agent, other];
  const dir = companion({action:"new",agent,title:"Письмо"},scope);
  const session = dir.selected!;
  assert.equal(dir.agents.length,2);
  assert.equal(companion({},[other]).chats.length,0);
  assert.throws(()=>companion({session},[other]));
  assert.throws(()=>companion({session,action:"send",text:"wrong"},scope));
  assert.throws(()=>accept(root,other,randomUUID(),"ask","wrong",undefined,session,true));
  const id = randomUUID();
  const send = () => accept(root,agent,id,"ask","hello",undefined,session,true);
  await waitFor(()=>send().state==="done");
  assert.equal(companion({session}).messages.length,2);
  assert.equal(companion({session},scope).messages[0]?.text,"hello");
  assert.equal(companion({session},scope).chats[0]?.title,"Письмо");
  const request = randomUUID();
  const fromWatch = () => accept(root, agent, request, "ask", "quick", undefined, undefined, true);
  await waitFor(() => fromWatch().state === "done");
  const main = companion({agent}, scope);
  assert.ok(main.selected && main.selected !== session);
  assert.deepEqual(main.chats.filter(c => c.inbox).map(c => c.id), [main.selected]);
  assert.equal(main.messages[0]?.text, "quick");
  assert.equal(companion({session}, scope).messages[0]?.text, "hello");
});
