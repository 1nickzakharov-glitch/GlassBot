import { listAgents } from "./store/agents.ts";
import { listSessions, threadOf, createSession } from "./store/sessions.ts";
import { activeRunFor, submit } from "./engine/engine.ts";
import { avatarEyes, hashString } from "../shared/avatar.ts";
import { HttpError } from "./router.ts";

// Only text from the visible branch. Never send instructions, tooling, credentials or workspace paths.
export function companion(body: Record<string,unknown>, allowed?: string[]) {
  const team = listAgents().filter(a => !allowed || allowed.includes(a.id));
  const agents = team.map(({ id,name,role,visual:{shape,color} }) => ({
    id,role,face:{name,color,shape,eyes:avatarEyes(shape, hashString(shape + ":" + color))}
  }));
  const sessions = listSessions().filter(s => !allowed || (s.kind === "chat" && team.some(a=>a.id === s.agentId)));
  const agent = team.find(a=>a.id === body.agent);
  let selected = sessions.find(s=>s.id === body.session);
  if (body.session && !selected) throw new HttpError(404,"Чат недоступен");
  if (!body.session && !body.action && agent) selected=sessions.find(s=>s.kind==="chat" && s.agentId===agent.id && !s.title);
  if (body.action === "new") {
    if (!agent || typeof body.title !== "string" || !body.title.trim()) throw new HttpError(400,"Нужно название и агент");
    selected = createSession({kind:"chat",agentId:agent.id,title:body.title.trim().slice(0,80)});
    sessions.unshift(selected);
  }
  if (body.action === "send") {
    if (!allowed && !selected && agent && typeof body.text === "string" && body.text.trim()) {
      selected = sessions.find(s=>s.kind==="chat" && s.agentId === agent.id && !s.title);
      if (!selected) {selected=createSession({kind:"chat",agentId:agent.id});sessions.unshift(selected);}
    }
    if (allowed || !selected || typeof body.text !== "string") throw new HttpError(400,"Чат недоступен");
    submit({sessionId:selected.id,text:body.text});
  }
  // Mark only the thread that opening the agent without a session would select.
  const inboxes = new Set(team.map(a => sessions.find(s => s.kind === "chat" && s.agentId === a.id && !s.title)?.id));
  const chats = sessions.map(s=>({
    id:s.id, agent:s.agentId, inbox:inboxes.has(s.id), title:s.title || team.find(a=>a.id===s.agentId)?.name || "Комната",
    preview:s.preview ?? "", updated:s.updatedAt, status:activeRunFor(s.id)?.status ?? "idle"
  }));
  const messages = selected ? threadOf(selected.id).slice(-80).map(m=>({
    id:m.id, mine:m.role==="user", agent:m.agentId, state:m.status,
    text:(m.parts.flatMap(p=>p.type==="text"?[p.text]:[]).join("\n") || m.error?.message || (m.status==="streaming"?"Печатает…":"Вложение или действие · откройте полную версию")).slice(0,6000)
  })) : [];
  return {agents,chats,selected:selected?.id,messages};
}
