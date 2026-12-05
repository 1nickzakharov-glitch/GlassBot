import { useEffect, useRef, useState } from "preact/hooks";
import { cardFinish, OBSIDIAN_INSTALLS, type CardPreview, type SharedCard } from "../../shared/types.ts";
import { Avatar } from "../components/Avatar.tsx";
import { Dialog } from "../components/overlay.tsx";
import { Button, TextField } from "../components/primitives.tsx";
import { api } from "../lib/api.ts";
import { renderCardArtwork } from "../lib/card-artwork.ts";
import { copyText } from "../lib/clipboard.ts";
import { t } from "../lib/i18n.ts";
import { importAgentCard, openAgent, toast } from "../state/store.ts";
import "../styles/sharing.css";

function CardFace({ card, qr, onArtwork }: { card: CardPreview; qr?: string; onArtwork?: (url: string) => void }) {
  const portrait = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const avatar = portrait.current?.querySelector("svg");
    if (!avatar) return;
    let current = true;
    void renderCardArtwork(card, avatar, qr).then((url) => {
      if (!current) return;
      setImage(url);
      onArtwork?.(url);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [card.name, card.role, card.number, card.finish, card.foil, card.visual.shape, card.visual.color, qr]);
  function tilt(event: PointerEvent) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = event.currentTarget as HTMLElement;
    const box = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    const y = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    el.style.setProperty("--rx", `${(0.5 - y) * 15}deg`);
    el.style.setProperty("--ry", `${(x - 0.5) * 20}deg`);
    el.style.setProperty("--foil-x", `${100 * x}%`);
    el.style.setProperty("--foil-y", `${100 * y}%`);
    el.style.setProperty("--foil-band", `${(x - 0.5) * 78}%`);
    el.style.setProperty("--foil-angle", `${(x - y) * 54 + 117}deg`);
    el.style.setProperty("--foil-strength", ".98");
  }
  function reset(event: PointerEvent) {
    const el = event.currentTarget as HTMLElement;
    for (const prop of ["--rx", "--ry", "--foil-x", "--foil-y", "--foil-band", "--foil-angle", "--foil-strength"]) el.style.removeProperty(prop);
  }
  return <div class={`share-tilt finish-${cardFinish(card.finish)} tier-${card.foil ?? 0}`} onPointerMove={tilt} onPointerLeave={reset} onPointerUp={reset} onPointerCancel={reset}>
    <div ref={portrait} hidden><Avatar visual={card.visual} size={200} collectible /></div>
    <div class="share-card">
      {image ? <img class="card-artwork" src={image} alt={[card.name, card.role, card.number ? `№ ${card.number}` : "", qr ? t("QR import code", "QR для импорта") : ""].filter(Boolean).join(" · ")} />
        : <span class="card-render-state" role={failed ? "alert" : "status"}>{failed ? t("Could not render artwork", "Не удалось отрисовать карточку") : t("Preparing artwork…", "Готовим карточку…")}</span>}
    </div>
  </div>;
}

function download(url: string, filename: string) {
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  link.click();
}

async function copyReceipt(receipt: string) {
  const copied = await copyText(receipt);
  toast(copied ? "success" : "error", copied
    ? t("Confirmation copied", "Подтверждение скопировано")
    : t("Could not copy confirmation", "Не удалось скопировать подтверждение"));
}

export function ShareDialog({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const [card, setCard] = useState<SharedCard | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [receipt, setReceipt] = useState("");
  const [receiptError, setReceiptError] = useState("");
  const [artwork, setArtwork] = useState("");

  useEffect(() => {
    let current = true;
    setCard(null);
    setArtwork("");
    void api.shareCard(agentId).then((result) => { if (current) { setCard(result); setError(false); } }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [agentId]);

  async function addReceipt(event: SubmitEvent) {
    event.preventDefault();
    if (!card || busy || !receipt.trim()) return;
    setBusy(true);
    setReceiptError("");
    try {
      const next = await api.confirmCardInstall(agentId, receipt.trim());
      if (next.finish !== card.finish) setArtwork("");
      setCard(next);
      setReceipt("");
      toast("success", next.installs === card.installs
        ? t("This installation was already counted", "Эта установка уже учтена")
        : t("Installation counted", "Установка учтена"));
    } catch (err) {
      setReceiptError(err instanceof Error ? err.message : t("Could not confirm installation", "Не удалось подтвердить установку"));
    } finally {
      setBusy(false);
    }
  }

  async function share(kind: "code" | "file" | "image") {
    if (!card || busy) return;
    try {
      if (kind === "code") {
        if (!await copyText(card.code)) throw new Error("clipboard");
        toast("success", t("Import code copied", "Код импорта скопирован"));
      } else if (kind === "image" && artwork) {
        download(artwork, `glasshouse-${card.number}-${cardFinish(card.finish)}.png`);
      } else if (kind === "file") {
        const url = URL.createObjectURL(new Blob([JSON.stringify(card.card, null, 2)], { type: "application/json" }));
        download(url, `glasshouse-${card.number}.json`);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      toast("error", t("Could not finish sharing", "Не удалось завершить передачу"));
    }
  }

  const receiptLabel = t("Installation confirmation code", "Код подтверждения установки");
  return <Dialog title={t("Share agent", "Поделиться агентом")} onClose={onClose} width={505} class="collectible-dialog" footer={card ? <>
    <Button size="sm" disabled={busy || !artwork} onClick={() => void share("image")}>{t("Save PNG", "Скачать PNG")}</Button>
    <Button size="sm" disabled={busy} icon="download" onClick={() => void share("file")}>JSON</Button>
    <Button size="sm" variant="primary" icon="copy" disabled={busy} onClick={() => void share("code")}>{t("Copy code", "Скопировать код")}</Button>
  </> : null}>
    <div class="share-dialog-body">
      {card ? <>
        <CardFace key={card.finish} card={card} qr={card.qr} onArtwork={setArtwork} />
        {!card.qr ? <p class="share-note">{t("Long profile. Send the full code or JSON to transfer it.", "Профиль длинный. Для передачи отправьте полный код или JSON.")}</p> : null}
        <div class="share-details">
          <span>{card.installs < OBSIDIAN_INSTALLS
            ? t(`${card.installs} / ${OBSIDIAN_INSTALLS} installs to Obsidian`, `${card.installs} / ${OBSIDIAN_INSTALLS} установок до обсидиана`)
            : t(`Obsidian · ${card.installs} installs`, `Обсидиан · установок: ${card.installs}`)}</span>
          <button class="link-btn" type="button" onClick={() => setShowInstructions(!showInstructions)} aria-expanded={showInstructions}>{t("Contents", "Содержимое")}</button>
        </div>
        <div class="share-details">
          <button class="link-btn" type="button" onClick={() => setShowReceipt(!showReceipt)} aria-expanded={showReceipt}>{t("Count an installation", "Засчитать установку")}</button>
          {card.installReceipt ? <button class="link-btn" type="button" onClick={() => void copyReceipt(card.installReceipt!)}>{t("Copy my confirmation", "Скопировать моё подтверждение")}</button> : null}
        </div>
        {showReceipt ? <form class="share-review" onSubmit={addReceipt}>
          <p>{t("Ask the recipient for the confirmation code shown after installation.", "Попросите у получателя код подтверждения, который появляется после добавления агента.")}</p>
          <label class="import-code">{receiptLabel}<TextField rows={2} ariaLabel={receiptLabel} value={receipt} onInput={setReceipt} maxLength={220} placeholder="GHR1.…" /></label>
          {receiptError ? <p class="field-hint is-error" role="alert">{receiptError}</p> : null}
          <Button size="sm" type="submit" disabled={busy || !receipt.trim()}>{t("Confirm", "Подтвердить")}</Button>
        </form> : null}
        {showInstructions ? <div class="share-review">
          {card.role ? <p>{card.role}</p> : null}
          <pre>{card.instructions}</pre>
          {card.greeting ? <pre>{card.greeting}</pre> : null}
        </div> : null}
      </> : <p role={error ? "alert" : "status"}>{error ? t("Could not create the card.", "Не удалось подготовить карточку.") : t("Preparing card…", "Готовим карточку…")}</p>}
    </div>
  </Dialog>;
}

async function readQr(file: File): Promise<string> {
  if (file.size > 12 * 1024 * 1024) throw new Error("size");
  const bitmap = await createImageBitmap(file);
  try {
    const factor = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * factor));
    canvas.height = Math.max(1, Math.round(bitmap.height * factor));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { default: jsQR } = await import("jsqr");
    const result = jsQR(data, canvas.width, canvas.height, { inversionAttempts: "attemptBoth" });
    if (!result || !/^GH[123]-/.test(result.data)) throw new Error("qr");
    return result.data;
  } finally {
    bitmap.close();
  }
}

export function ImportCardDialog({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState<{ input: unknown; card: CardPreview } | null>(null);
  const [opened, setOpened] = useState(false);
  const [installed, setInstalled] = useState<{ agentId: string; receipt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const qrRef = useRef<HTMLInputElement>(null);
  async function load(source: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const input = await source();
      const card = await api.previewCard(input);
      setPreview({ input, card });
      setOpened(false);
    } catch {
      setError(t("Could not read this card. Check the import code or choose a GlassBot file or QR.", "Карточка не прочиталась. Проверьте код или выберите JSON либо QR GlassBot."));
    } finally {
      setBusy(false);
    }
  }
  function pick(file: File | undefined, qr: boolean) {
    if (!file) return;
    void load(async () => {
      if (qr) return readQr(file);
      if (file.size > 512_000) throw new Error("size");
      return JSON.parse(await file.text());
    });
  }
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    const result = await importAgentCard(preview.input);
    if (result?.installReceipt) {
      setInstalled({ agentId: result.agent.id, receipt: result.installReceipt });
      setBusy(false);
    } else if (result) {
      await openInstalled(result.agent.id);
    } else setBusy(false);
  }
  async function openInstalled(agentId: string) {
    onClose();
    await openAgent(agentId);
  }
  if (installed) return <Dialog title={t("Agent added", "Агент добавлен")} width={465} onClose={onClose} footer={<>
    <Button icon="copy" onClick={() => void copyReceipt(installed.receipt)}>{t("Copy confirmation", "Скопировать подтверждение")}</Button>
    <Button variant="primary" onClick={() => void openInstalled(installed.agentId)}>{t("Open agent", "Открыть агента")}</Button>
  </>}>
    <p>{t("Send this confirmation to the person who shared the card to count your installation.", "Отправьте подтверждение тому, кто поделился карточкой, чтобы ваша установка засчиталась.")}</p>
  </Dialog>;
  const label = t("Import code", "Код импорта");
  return <Dialog title={t("Import agent", "Импорт агента")} width={505} class="collectible-dialog" onClose={onClose} footer={
    preview ? <Button variant="primary" disabled={busy} onClick={() => opened ? void confirm() : setOpened(true)}>{opened ? t("Add agent", "Добавить агента") : t("Open pack", "Открыть упаковку")}</Button>
      : <Button variant="primary" disabled={busy || !code.trim()} onClick={() => void load(async () => code.trim())}>{t("Preview card", "Посмотреть карточку")}</Button>
  }>
    {!preview ? <div class="share-dialog-body">
      <label class="import-code">{label}<TextField rows={3} ariaLabel={label} value={code} onInput={setCode} maxLength={150000} placeholder="GH3-…" autoFocus /></label>
      <div class="share-import-actions">
        <input ref={fileRef} type="file" hidden accept=".json,application/json" onChange={(e) => pick(e.currentTarget.files?.[0], false)} />
        <input ref={qrRef} type="file" hidden accept="image/*" onChange={(e) => pick(e.currentTarget.files?.[0], true)} />
        <Button disabled={busy} icon="upload" onClick={() => fileRef.current?.click()}>{t("Open JSON", "Открыть JSON")}</Button>
        <Button disabled={busy} icon="scan-search" onClick={() => qrRef.current?.click()}>{t("Read QR image", "Распознать QR")}</Button>
      </div>
      {error ? <p class="field-hint is-error" role="alert">{error}</p> : null}
    </div> : <div class="share-dialog-body">
      <div class={`pack-stage${opened ? " is-open" : ""}`}>
        <div class="card-pack" aria-hidden="true">
          <div class="pack-cap" />
          <div class="pack-sleeve"><span>GlassBot</span><Avatar visual={preview.card.visual} size={92} /></div>
        </div>
        {opened ? <div class="pack-reveal"><CardFace card={preview.card} /></div> : null}
      </div>
      {opened ? <>
        <div class="share-review">
          <p>{t("Starts in chat-only mode. Review the sender’s instructions before adding.", "Агент начнёт в режиме «Только чат». Проверьте инструкции отправителя перед добавлением.")}</p>
          {preview.card.modelHint ? <p>{t("Suggested model", "Модель автора")} · {preview.card.modelHint}</p> : null}
          <pre>{preview.card.instructions}</pre>
          {preview.card.greeting ? <pre>{preview.card.greeting}</pre> : null}
        </div>
      </> : null}
      <button class="link-btn" type="button" onClick={() => setPreview(null)}>{t("Choose another card", "Выбрать другую карточку")}</button>
    </div>}
  </Dialog>;
}
