import { createApi, toHttpError } from "./api.ts";
import { eventsAfter, currentSeq } from "./bus.ts";
import { companion } from "./companion.ts";
// Explicit opt-in, scoped agents, no access to the desktop API or approval endpoints.
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { paths } from "./paths.ts";
import { avatarEyes, hashString } from "../shared/avatar.ts";
import { getAgent } from "./store/agents.ts";
import { readJsonSync, writeJsonSync } from "./store/json.ts";
import { childrenOf, createSession, getMessage, listSessions } from "./store/sessions.ts";
import { activeRunFor, submit } from "./engine/engine.ts";

type Receipt = { agent: string; session?: string; message?: string; kind: string };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function accept(root: string, agent: string, id: string, kind: string, text: string, audio?: string, session?: string, inbox = false) {
  if (!uuid.test(id) || !["ask", "note", "reminder", "audio"].includes(kind) ||
      typeof text !== "string" || !text.trim() || text.length > 4000) throw Error("invalid");
  const file = join(root, id.toLowerCase());
  const receipt = file + ".json";
  if (!existsSync(receipt)) {
    if (kind === "ask") {
      if (!getAgent(agent)) throw Error("agent");
      const title = inbox ? undefined : "Apple Watch";
      if (session && !listSessions().some(s=>s.id===session && s.agentId===agent && s.kind==="chat")) throw Error("chat");
      const chat = listSessions().find(s => s.agentId === agent && (session ? s.id === session : s.title === title) && s.kind === "chat")
        ?? createSession({ kind: "chat", agentId: agent, title });
      // Reserve before dispatch. After a crash we prefer manual review to running a command twice.
      writeJsonSync(receipt, { agent, kind, session: chat.id });
      const message = submit({ sessionId: chat.id, text });
      writeJsonSync(receipt, { agent, kind, session: chat.id, message: message.id });
    } else {
      if (kind === "audio") {
        if (typeof audio !== "string" || audio.length > 8_000_000) throw Error("audio");
        const bytes = Buffer.from(audio, "base64");
        if (bytes.toString("ascii", 4, 8) !== "ftyp") throw Error("audio");
        writeFileSync(file + ".m4a", bytes, { mode: 0o600 });
      }
      writeJsonSync(receipt, { agent, kind, text, saved: new Date().toISOString() });
    }
  }
  const r = readJsonSync<Receipt | null>(receipt, null);
  if (!r || r.agent !== agent || r.kind !== kind) throw Error("conflict");
  if (kind !== "ask") return { state: "done", result: "Сохранено на Mac" };
  const review = { state: "error", result: "Проверьте чат на Mac" };
  if (!r.session || !r.message || !getMessage(r.session, r.message)) return review;
  const answer = childrenOf(r.session, r.message).find(m => m.role === "assistant");
  if (answer?.status === "done") {
    const body = answer.parts.flatMap(p => p.type === "text" ? [p.text] : []).join("\n");
    return { state: "done", result: body.slice(0, 4000) || "Подробности на Mac" };
  }
  if (answer?.status === "error" || answer?.status === "stopped") return review;
  const run = activeRunFor(r.session);
  if (!run && !answer && getMessage(r.session, r.message)?.status !== "queued") return review;
  return { state: "running", result: run?.status === "awaiting" ? "Подтвердите на Mac" : "Агент работает" };
}

export function wristServer(host: string, agent = "agent_assistant", port = 4319, showPairing = true, scope = "", phoneUI = false) {
  const router = phoneUI ? createApi({artifactOrigin:""}) : null;
  const allowed = [...new Set([agent, ...scope.split(",").map(a=>a.trim()).filter(Boolean)])];
  if (!allowed.every(id=>getAgent(id))) throw Error("Неизвестный агент");
  if (!isIPv4(host) || host === "0.0.0.0" || !getAgent(agent)) throw Error("Укажите IP интерфейса и ID агента");
  const root = join(paths.root(), "watch");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const key = join(root, "key.pem"), cert = join(root, "cert.pem"), secret = join(root, "secret-" + createHash("sha256").update(phoneUI ? "phone-ui-v1:"+JSON.stringify(allowed) : scope ? JSON.stringify(allowed) : agent).digest("hex").slice(0,16));
  if (!existsSync(cert) || !existsSync(key) || Date.parse(new X509Certificate(readFileSync(cert)).validTo) <= Date.now()) {
    execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","365","-subj","/CN=GlassBot","-keyout",key,"-out",cert], { stdio: "ignore" });
  }
  if (!existsSync(secret)) writeFileSync(secret, randomBytes(32).toString("hex"), { mode: 0o600 });
  const token = readFileSync(secret, "utf8");
  const pin = new X509Certificate(readFileSync(cert)).fingerprint256.replaceAll(":", "").toLowerCase();
  const auth = Buffer.from("Bearer " + token);
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert), requestTimeout: 30000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (req.method !== "POST" || req.url !== "/capture" || req.headers.origin ||
        supplied.length !== auth.length || !timingSafeEqual(supplied, auth)) return res.writeHead(403).end();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        if ((size += c.length) > 8_100_000) return res.writeHead(413).end();
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const { id, kind, text, audio, session } = body;
      if (kind === "interface") {
        if (!router) return res.writeHead(403).end();
        const {method,path,payload} = body;
        if(typeof path !== "string" || !path.startsWith("/api/") || !["GET","POST","PUT","PATCH","DELETE"].includes(method)) throw Error("bad request");
        const url=new URL(path,"https://localhost");
        const reply=(status:number,value:unknown)=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({status,json:JSON.stringify(value ?? {ok:true})}));
        if(method==="GET" && url.pathname==="/api/events"){
          const since=Number(url.searchParams.get("since"));
          return reply(200,{events:eventsAfter(since),seq:currentSeq()});
        }
        const match=router.match(method,url.pathname);
        if(!match) return reply(404,{error:{message:"Метод недоступен"}});
        try {
          return reply(200,await match.handler({req,res,url,query:url.searchParams,params:match.params,body:payload}));
        } catch(err) {
          const failure=toHttpError(err);
          return reply(failure.status,{error:{code:failure.code,message:failure.message}});
        }
      }
      const target = body.agent || agent;
      if (!allowed.includes(target) || (!scope && (session || kind === "workspace"))) return res.writeHead(403).end();
      const selected = getAgent(target);
      if (!selected) return res.writeHead(404).end();
      const { shape, color } = selected.visual;
      const profile = { name: selected.name, shape, color, eyes: avatarEyes(shape, hashString(shape + ":" + color)) };
      if (kind === "workspace") {
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(companion(body,allowed)));
      }
      if (kind === "profile") {
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({profile, phoneUI, agentId:target, history:Boolean(scope), state: "done", result: ""}));
      }
      if (typeof id !== "string") throw Error("id");
      const reply = accept(root, target, id, kind, text, audio, session, Boolean(scope));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...reply, profile }));
    } catch {
      res.writeHead(400).end();
    }
  });
  server.on("error", () => console.error("GlassBot Watch: адрес или порт недоступен"));
  server.listen(port, host, () => showPairing && console.log("GlassBot Watch · " + (phoneUI ? "ПОЛНЫЙ ДОСТУП К GLASSBOT" : allowed.join(", ")) + (scope ? " (с историей чатов)" : "") + " · секрет для iPhone, не публикуйте:\n" + host + "|" + pin + "|" + token));
  return server;
}
