// Run the actual Swift networking client against an isolated Mac daemon with an offline model.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { bootDaemon, registerOfflineProviders, removeDir } from "../tests/helpers.ts";
import { wristServer } from "../src/daemon/wrist.ts";
import { stopAll } from "../src/daemon/engine/engine.ts";
import { flushSessions } from "../src/daemon/store/sessions.ts";
import { X509Certificate } from "node:crypto";
import { spawn } from "node:child_process";
const root = await bootDaemon();
await registerOfflineProviders();
const server = wristServer("127.0.0.1", "agent_assistant", 4319, false, "agent_engineer", true);
try {
  await once(server,"listening");
  const folder = join(root,"watch");
  const token = readFileSync(join(folder, readdirSync(folder).find(f=>f.startsWith("secret-"))),"utf8");
  const pin = new X509Certificate(readFileSync(join(folder,"cert.pem"))).fingerprint256.replaceAll(":","").toLowerCase();
  const model = readFileSync("apple/Core/Identity.swift","utf8").split("struct Buddy")[0]+readFileSync("apple/Core/Directory.swift","utf8")+readFileSync("apple/Shared/Link.swift","utf8").split("@MainActor")[0].replace("import WatchConnectivity","");
  const client = readFileSync("apple/Phone/Pairing.swift","utf8");
  const child = spawn("xcrun",["swift","-"],{stdio:["pipe","inherit","inherit"],env:{...process.env,PAIR:"127.0.0.1|"+pin+"|"+token}});
  child.stdin.end(model + client + `
let pair = Pairing(ProcessInfo.processInfo.environment["PAIR"]!)!
let task = Capture(kind:"ask",text:"Hello from the watch")
let wrong = Pairing(pair.host + "|" + String(repeating:"0",count:64) + "|" + pair.token)!
do {
  _ = try await wrong.post(task)
  print("Untrusted certificate accepted")
  exit(1)
} catch { print("Wrong pin rejected") }
let preview = try await pair.post(Capture(kind:"profile",text:""))
let snapshot = try await pair.interface(JSONSerialization.data(withJSONObject:["kind":"interface","method":"GET","path":"/api/state"]))
guard preview.phoneUI == true, snapshot.status == 200,
      let state = try JSONSerialization.jsonObject(with:Data(snapshot.json.utf8)) as? [String:Any],
      state["agents"] != nil, state["sessions"] != nil else {exit(1)}
print("iPhone workspace OK")
guard preview.profile.shape == AgentFace.starter.shape,
      preview.profile.eyes == AgentFace.starter.eyes,
      preview.profile.color == AgentFace.starter.color else { exit(1) }
var reply = try await pair.post(task)
guard preview.profile == reply.profile else { exit(1) }
print("Active agent profile OK")
for _ in 0..<30 where reply.state == "running" {
  try await Task.sleep(for:.milliseconds(200))
  reply = try await pair.post(task)
}
guard reply.state == "done", !reply.result.isEmpty else { exit(1) }
let team = try await pair.workspace([:])
guard team.agents.count == 2, team.chats.count == 1 else { exit(1) }
let created = try await pair.workspace(["action":"new","title":"Тест","agent":"agent_engineer"])
guard let id = created.selected else {exit(1)}
let question = Capture(kind:"ask",text:"Test",agent:"agent_engineer",session:id)
var second = try await pair.post(question)
for _ in 0..<30 where second.state == "running" {
  try await Task.sleep(for:.milliseconds(200))
  second = try await pair.post(question)
}
guard second.state == "done" else {exit(1)}
let history = try await pair.workspace(["session":id])
guard history.messages.first?.text == "Test", history.chats.first(where:{$0.id==id})?.agent == "agent_engineer" else {exit(1)}
print("Swift → TLS → GlassBot → Swift OK · two agents and new chat")
`);
  const [code] = await once(child,"exit");
  if (code !== 0) process.exitCode = 1;
} finally {
  server.close();
  await stopAll();
  await flushSessions();
  await removeDir(root);
}
