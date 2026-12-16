// Overlays: dialogs, anchored menus and toasts.
// Esc always goes to the topmost layer, so a menu opened inside a dialog closes first.
import { createPortal } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChild, CSSProperties, VNode } from "preact";
import { Icon, type IconLike } from "./Icon.tsx";
import { Button } from "./primitives.tsx";
import { t } from "../lib/i18n.ts";
import { ui, type Toast } from "../state/store.ts";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface Layer {
  el: HTMLElement;
  close: () => void;
  /** Tab cycles inside the layer (dialogs) */
  trap: boolean;
  /** Up/Down move between items (menus) */
  nav: boolean;
}

const layers: Layer[] = [];

function onKey(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const top = layers[layers.length - 1];
  if (!top) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    top.close();
    return;
  }
  if (top.nav && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    const items = Array.from(top.el.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    e.preventDefault();
    items[next]?.focus();
    return;
  }
  if (top.trap && e.key === "Tab") {
    const items = Array.from(top.el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (!items.length) {
      e.preventDefault();
      top.el.focus();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    const outside = !top.el.contains(active);
    if (e.shiftKey && (active === first || outside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || outside)) {
      e.preventDefault();
      first.focus();
    }
  }
}

function pushLayer(layer: Layer): void {
  if (!layers.length) document.addEventListener("keydown", onKey, true);
  layers.push(layer);
}

function popLayer(layer: Layer): void {
  const i = layers.indexOf(layer);
  if (i >= 0) layers.splice(i, 1);
  if (!layers.length) document.removeEventListener("keydown", onKey, true);
}

function overlayRoot(): HTMLElement {
  return document.getElementById("overlay") ?? document.body;
}

/* ── Dialog ── */

interface DialogProps {
  onClose: () => void;
  title?: ComponentChild;
  subtitle?: ComponentChild;
  children: ComponentChild;
  footer?: ComponentChild;
  width?: number;
  class?: string;
  /** the content renders its own header; use DialogClose for the corner button */
  bare?: boolean;
}

export function DialogClose({ onClick }: { onClick: () => void }) {
  const label = t("Close", "Закрыть");
  return (
    <button type="button" class="icon-btn dialog-close" aria-label={label} data-tip={label} data-tip-pos="bottom" onClick={onClick}>
      <Icon name="x" size={16} />
    </button>
  );
}

export function Dialog({ onClose, title, subtitle, children, footer, width = 520, class: cls, bare }: DialogProps) {
  const [closing, setClosing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const started = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const close = useCallback((): void => {
    if (started.current) return;
    started.current = true;
    setClosing(true);
    timer.current = window.setTimeout(() => closeRef.current(), 150);
  }, []);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const layer: Layer = { el, close, trap: true, nav: false };
    pushLayer(layer);
    const prev = document.activeElement as HTMLElement | null;
    const target = el.querySelector<HTMLElement>("[data-autofocus]") ?? el;
    target.focus({ preventScroll: true });
    return () => {
      popLayer(layer);
      clearTimeout(timer.current);
      if (prev && prev.isConnected) prev.focus({ preventScroll: true });
    };
  }, [close]);

  return createPortal(
    <div
      class={`overlay${closing ? " is-closing" : ""}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div ref={panel} class={`dialog${bare ? " is-bare" : ""}${cls ? ` ${cls}` : ""}`} style={{ width: width + "px" }} role="dialog" aria-modal="true" tabIndex={-1} aria-label={typeof title === "string" ? title : undefined}>
        {!bare ? (
          <header class="dialog-head">
            <div class="u-grow">
              {title ? <h2 class="dialog-title">{title}</h2> : null}
              {subtitle ? <div class="dialog-subtitle">{subtitle}</div> : null}
            </div>
            <DialogClose onClick={close} />
          </header>
        ) : null}
        <div class="dialog-body">{children}</div>
        {footer ? <footer class="dialog-foot">{footer}</footer> : null}
      </div>
    </div>,
    overlayRoot(),
  );
}

interface ConfirmProps {
  title: string;
  body: ComponentChild;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function Confirm({ title, body, confirmLabel, cancelLabel, danger, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog
      onClose={onClose}
      title={title}
      width={400}
      footer={
        <>
          <Button autoFocus onClick={onClose}>
            {cancelLabel ?? t("Cancel", "Отмена")}
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div class="confirm-body">{body}</div>
    </Dialog>
  );
}

/* ── Menu ── */

export type MenuItem =
  | { header: ComponentChild }
  | {
      icon?: IconLike;
      label: ComponentChild;
      danger?: boolean;
      disabled?: boolean;
      /** shows a check mark instead of the icon */
      checked?: boolean;
      onSelect: () => void;
    }
  | "sep";

export interface MenuTriggerProps {
  open: boolean;
  toggle: (e: MouseEvent) => void;
}

export function Menu({ items, trigger, align = "end", header }: { items: MenuItem[]; trigger: (p: MenuTriggerProps) => VNode; align?: "start" | "end"; header?: ComponentChild }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  const timer = useRef(0);

  const place = useCallback((): void => {
    const a = anchor.current?.getBoundingClientRect();
    const el = pop.current;
    if (!a || !el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = align === "end" ? a.right - w : a.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = a.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 6);
    setPos({ left: left + "px", top: top + "px", minWidth: Math.max(a.width, 200) + "px", visibility: "visible" });
  }, [align]);

  const close = useCallback((restoreFocus: boolean): void => {
    setClosing(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
      if (restoreFocus) anchor.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    }, 110);
  }, []);

  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    place();
    const layer: Layer = { el, close: () => close(true), trap: false, nav: true };
    pushLayer(layer);
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node;
      if (!el.contains(target) && !anchor.current?.contains(target)) close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      popLayer(layer);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      clearTimeout(timer.current);
    };
  }, [open, place, close]);

  const toggle = (e: MouseEvent): void => {
    e.stopPropagation();
    clearTimeout(timer.current);
    if (open) close(true);
    else {
      setClosing(false);
      setOpen(true);
    }
  };

  return (
    <>
      <span ref={anchor} class="menu-anchor">
        {trigger({ open, toggle })}
      </span>
      {open
        ? createPortal(
            <div ref={pop} class={`menu${closing ? " is-closing" : ""}`} style={pos} role="menu">
              {header ? <div class="menu-head">{header}</div> : null}
              {items.map((item, i) =>
                item === "sep" ? (
                  <div key={i} class="menu-sep" />
                ) : "header" in item ? (
                  <div key={i} class="menu-head">
                    {item.header}
                  </div>
                ) : (
                  <button
                    key={i}
                    type="button"
                    role="menuitem"
                    class={`menu-item${item.danger ? " is-danger" : ""}`}
                    disabled={item.disabled}
                    onClick={() => {
                      close(true);
                      item.onSelect();
                    }}
                  >
                    <span class="menu-item-icon">{item.checked ? <Icon name="check" size={14} /> : item.icon ? <Icon name={item.icon} size={14} /> : null}</span>
                    <span class="u-grow u-truncate">{item.label}</span>
                  </button>
                ),
              )}
            </div>,
            overlayRoot(),
          )
        : null}
    </>
  );
}

/* ── Toasts ── */

const TOAST_ICON: Record<Toast["level"], IconLike> = { info: "info", success: "circle-check", error: "circle-alert" };

export function Toasts() {
  return createPortal(
    <div class="toasts" role="status" aria-live="polite">
      {ui.toasts.value.map((item) => (
        <div key={item.id} class={`toast toast-${item.level}`}>
          <Icon name={TOAST_ICON[item.level]} size={15} />
          <span>{item.text}</span>
        </div>
      ))}
    </div>,
    overlayRoot(),
  );
}
