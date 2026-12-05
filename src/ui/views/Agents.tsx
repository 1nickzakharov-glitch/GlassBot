// Agents: the team grid. A card opens the two-column editor; the chat is one click away.
import { useState } from "preact/hooks";
import type { Agent } from "../../shared/types.ts";
import { Avatar } from "../components/Avatar.tsx";
import { Icon } from "../components/Icon.tsx";
import { Button, Chip, IconButton } from "../components/primitives.tsx";
import { ImportCardDialog } from "./AgentSharing.tsx";
import { Page } from "./Page.tsx";
import { chatsOf, data, effectiveModel, effectiveProvider, openAgent, ui } from "../state/store.ts";
import { memo } from "../lib/memo.ts";
import { t } from "../lib/i18n.ts";

function AgentCard({ agent, chats }: { agent: Agent; chats: number }) {
  const [hover, setHover] = useState(false);
  const provider = effectiveProvider(agent);
  const model = effectiveModel(agent, provider);
  const ready = provider?.status === "ok";
  return (
    <article class="agent-card" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button type="button" class="agent-card-main" onClick={() => (ui.editor.value = { agentId: agent.id })} aria-label={t(`Open ${agent.name} settings`, `Открыть настройки агента ${agent.name}`)}>
        <span class="agent-card-avatar">
          <Avatar visual={agent.visual} size={64} live={hover} />
        </span>
        <span class="agent-card-name u-truncate">{agent.name}</span>
        <span class="agent-card-role u-clamp2">{agent.role}</span>
      </button>
      <div class="agent-card-chips">
        {ready ? (
          <Chip icon={provider?.kind === "subscription" ? "zap" : "cpu"} title={provider?.name}>
            {model ? model.replace(/^.*\//, "") : (provider?.name ?? "")}
          </Chip>
        ) : (
          <Chip icon="triangle-alert" class="is-warn">
            {t("No model", "Нет модели")}
          </Chip>
        )}
        {agent.skills.length ? <Chip icon="sparkles">{agent.skills.length}</Chip> : null}
      </div>
      <div class="agent-card-foot">
        <span class="u-caption">{chats ? t(`${chats} ${chats === 1 ? "chat" : "chats"}`, `${chats} ${chats % 10 === 1 && chats % 100 !== 11 ? "чат" : [2, 3, 4].includes(chats % 10) && ![12, 13, 14].includes(chats % 100) ? "чата" : "чатов"}`) : t("No chats yet", "Пока без чатов")}</span>
        <span class="u-grow" />
        <IconButton icon="share" size={28} iconSize={15} label={t("Share agent", "Поделиться агентом")} onClick={() => (ui.shareAgentId.value = agent.id)} />
        <IconButton icon="sliders-horizontal" size={28} iconSize={15} label={t("Settings", "Настройки")} onClick={() => (ui.editor.value = { agentId: agent.id })} />
        <Button size="sm" icon="message-circle" onClick={() => void openAgent(agent.id)}>
          {t("Chat", "Чат")}
        </Button>
      </div>
    </article>
  );
}

const Card = memo(AgentCard);

export function AgentsView() {
  const agents = data.agents.value;
  const [importing, setImporting] = useState(false);

  return (
    <Page
      title={t("Agents", "Агенты")}
      subtitle={t(`${agents.length} on your team — each with its own face, model and permissions`, `В команде ${agents.length} — у каждого свой облик, модель и разрешения`)}
      actions={
        <>
          <Button icon="upload" onClick={() => setImporting(true)}>
            {t("Import card", "Импорт карточки")}
          </Button>
          <Button variant="primary" icon="plus" onClick={() => (ui.editor.value = { agentId: null })}>
            {t("New agent", "Новый агент")}
          </Button>
        </>
      }
    >
      <div class="agent-grid">
        {agents.map((a) => (
          <Card key={a.id} agent={a} chats={chatsOf(a.id).length} />
        ))}
        <button type="button" class="agent-new" onClick={() => (ui.editor.value = { agentId: null })}>
          <span class="agent-new-icon">
            <Icon name="plus" size={20} stroke={2} />
          </span>
          <span>{t("New agent", "Новый агент")}</span>
        </button>
      </div>
      {importing ? <ImportCardDialog onClose={() => setImporting(false)} /> : null}
    </Page>
  );
}
