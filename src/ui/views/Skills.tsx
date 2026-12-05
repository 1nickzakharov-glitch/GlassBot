import { useState } from "preact/hooks";
import { Button, TextField } from "../components/primitives.tsx";
import { Confirm, Dialog } from "../components/overlay.tsx";
import { skillLabel } from "../lib/skills.ts";
import { t } from "../lib/i18n.ts";
import { createSkill, data, deleteSkill } from "../state/store.ts";
import { Page, Row, Section } from "./Page.tsx";

function SkillForm({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  async function save() {
    if (saving || !name.trim() || !body.trim()) return;
    setSaving(true);
    if (await createSkill({ name, description, body })) onClose();
    else setSaving(false);
  }
  const nameLabel = t("Name", "Название");
  const descriptionLabel = t("Description", "Описание");
  const bodyLabel = t("Instructions", "Инструкции");
  return <Dialog title={t("New skill", "Новый навык")} onClose={onClose} width={520} footer={
    <Button variant="primary" disabled={!name.trim() || !body.trim()} loading={saving} onClick={() => void save()}>{t("Create skill", "Создать навык")}</Button>
  }>
    <div class="skill-form">
      <label>{nameLabel}<TextField ariaLabel={nameLabel} value={name} onInput={setName} maxLength={60} autoFocus /></label>
      <label>{descriptionLabel}<TextField ariaLabel={descriptionLabel} value={description} onInput={setDescription} maxLength={240} /></label>
      <label>{bodyLabel}<TextField ariaLabel={bodyLabel} value={body} onInput={setBody} maxLength={20000} rows={7} /></label>
    </div>
  </Dialog>;
}

export function SkillsView() {
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const skills = data.skills.value;
  const custom = skills.filter((skill) => skill.source === "custom");
  const builtin = skills.filter((skill) => skill.source === "builtin");
  return <Page title={t("Skills", "Навыки")} subtitle={t("Reusable instructions. Assign them in an agent’s settings.", "Переиспользуемые инструкции. Их можно назначить в настройках агента.")}
    actions={<Button icon="plus" variant="primary" onClick={() => setCreating(true)}>{t("New skill", "Новый навык")}</Button>}>
    <Section title={t("Your skills", "Ваши навыки")}>
      {custom.length ? custom.map((skill) => <Row key={skill.id} title={skill.name} text={skill.description}>
        <Button size="sm" variant="ghost" onClick={() => setDeleting(skill.id)}>{t("Delete", "Удалить")}</Button>
      </Row>) : <div class="work-empty">{t("No custom skills yet.", "У вас пока нет своих навыков.")}</div>}
    </Section>
    {builtin.length ? <Section title={t("Built in", "Встроенные")}>
      {builtin.map((skill) => {
        const label = skillLabel(skill);
        return <Row key={skill.id} title={label.name} text={label.description} />;
      })}
    </Section> : null}
    {creating ? <SkillForm onClose={() => setCreating(false)} /> : null}
    {deleting ? <Confirm title={t("Delete this skill?", "Удалить навык?")} body={t("Agents using it will no longer receive its instructions.", "Агенты, использующие навык, перестанут получать его инструкции.")} confirmLabel={t("Delete", "Удалить")} cancelLabel={t("Cancel", "Отмена")} danger onConfirm={() => deleteSkill(deleting)} onClose={() => setDeleting(null)} /> : null}
  </Page>;
}
