// UI entry: styles first, then the app.
import { render } from "preact";
import { App } from "./app.tsx";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/layout.css";
import "./styles/chat.css";
import "./styles/markdown.css";
import "./styles/views.css";

render(<App />, document.getElementById("app")!);

import {isDark,saveSettings,newChat,setView,ui,VIEWS} from "./state/store.ts";
window.addEventListener("glassbot-command",event=>{
  const command=(event as CustomEvent).detail;
  if(command==="theme") void saveSettings({theme: isDark() ? "light" : "dark"});
  else if(command==="new") void newChat();
  else if(command==="search"){setView("chats");ui.sidebarOpen.value=true; requestAnimationFrame(()=>document.querySelector<HTMLInputElement>(".sidebar-search input")?.focus());}
  else if(command==="settings" || VIEWS.some(v=>v.id===command))setView(command);
});
