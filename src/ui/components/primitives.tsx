// Small building blocks shared by every screen: buttons, switches, segmented controls, chips, fields.
import { h } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChild, CSSProperties, LooseInputHTMLAttributes, Ref } from "preact";
import { Icon, type IconLike } from "./Icon.tsx";

export type { CSSProperties, Ref };

/* ── Button ── */

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

interface ButtonProps {
  variant?: Variant;
  size?: Size;
  icon?: IconLike;
  iconAfter?: IconLike;
  loading?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
  /** moves focus here when the button mounts inside a dialog */
  autoFocus?: boolean;
  /** tooltip text */
  title?: string;
  class?: string;
  style?: CSSProperties;
  onClick?: (e: MouseEvent) => void;
  ref?: Ref<HTMLButtonElement>;
  children?: ComponentChild;
}

export function Button({ variant = "secondary", size = "md", icon, iconAfter, loading, disabled, type = "button", autoFocus, title, class: cls, style, onClick, ref, children }: ButtonProps) {
  const iconSize = size === "sm" ? 14 : 15;
  return (
    <button
      ref={ref}
      type={type}
      class={`btn btn-${variant} btn-${size}${cls ? ` ${cls}` : ""}`}
      disabled={disabled || loading}
      data-tip={title}
      data-autofocus={autoFocus ? "" : undefined}
      style={style}
      onClick={onClick}
    >
      {loading ? <span class="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={iconSize} /> : null}
      {children}
      {iconAfter && !loading ? <Icon name={iconAfter} size={iconSize} /> : null}
    </button>
  );
}

/* ── IconButton ── */

interface IconButtonProps {
  icon: IconLike;
  /** accessible name and tooltip */
  label: string;
  size?: number;
  iconSize?: number;
  active?: boolean;
  danger?: boolean;
  loading?: boolean;
  disabled?: boolean;
  tipPos?: "top" | "bottom";
  class?: string;
  style?: CSSProperties;
  onClick?: (e: MouseEvent) => void;
  ref?: Ref<HTMLButtonElement>;
  /** extra content rendered after the icon (labels, counts) */
  children?: ComponentChild;
}

export function IconButton({ icon, label, size = 30, iconSize = 16, active, danger, loading, disabled, tipPos = "top", class: cls, style, onClick, ref, children }: IconButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      class={`icon-btn${active ? " is-active" : ""}${danger ? " is-danger" : ""}${children ? " has-text" : ""}${cls ? ` ${cls}` : ""}`}
      style={{ width: children ? undefined : size + "px", height: size + "px", ...style }}
      aria-label={label}
      aria-pressed={active}
      data-tip={label}
      data-tip-pos={tipPos}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading ? <span class="spinner" aria-hidden="true" /> : <Icon name={icon} size={iconSize} />}
      {children}
    </button>
  );
}

/* ── Toggle ── */

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} class={`toggle${checked ? " is-on" : ""}`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span class="toggle-knob" />
    </button>
  );
}

/* ── Segmented ── */

export interface SegmentOption<T extends string = string> {
  value: T;
  label: string;
  icon?: IconLike;
  /** only honoured by Select */
  disabled?: boolean;
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: SegmentOption<T>[]; onChange: (next: T) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  const place = useCallback((): void => {
    const el = ref.current;
    const bar = thumb.current;
    if (!el || !bar) return;
    const active = el.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!active) return;
    bar.style.width = `${active.offsetWidth}px`;
    bar.style.transform = `translateX(${active.offsetLeft}px)`;
  }, []);

  useLayoutEffect(() => {
    place();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, options.length, place]);

  // the thumb is placed before first paint; the slide animation only starts afterwards
  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <div ref={ref} class={`segmented${ready ? " is-ready" : ""}`} role="radiogroup" aria-label={label}>
      <div ref={thumb} class="segmented-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} class="segmented-item" tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}>
          {o.icon ? <Icon name={o.icon} size={14} /> : null}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/* ── Chip ── */

export function Chip({ icon, children, color, class: cls, title }: { icon?: IconLike; children: ComponentChild; color?: string; class?: string; title?: string }) {
  return (
    <span class={`chip${cls ? ` ${cls}` : ""}`} style={color ? { background: `color-mix(in srgb, ${color} 16%, transparent)`, color: "var(--ink)" } : undefined} data-tip={title}>
      {icon ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
  );
}

/* ── Fields ── */

interface TextFieldProps {
  value: string;
  onInput: (next: string) => void;
  placeholder?: string;
  type?: "text" | "password" | "search" | "number" | "time";
  /** multiline when set */
  rows?: number;
  autoFocus?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  maxLength?: number;
  name?: string;
  ariaLabel?: string;
  class?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  onEnter?: () => void;
}

/** Single-line input or auto-growing textarea (keeps the system font, never monospace). */
export function TextField({ value, onInput, placeholder, type = "text", rows, autoFocus, disabled, invalid, maxLength, name, ariaLabel, class: cls, onFocus, onBlur, onKeyDown, onEnter }: TextFieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  /** `rows` is the maximum number of lines the field grows to (line-height 22px + 20px of padding, see .field-area) */
  const autoGrow = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, (rows ?? 3) * 22 + 20)}px`;
  }, [rows]);

  const handleKey = (e: KeyboardEvent): void => {
    onKeyDown?.(e);
    if (onEnter && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      onEnter();
    }
  };

  if (rows !== undefined) {
    return (
      <textarea
        ref={ref}
        class={`field-input field-area${invalid ? " is-invalid" : ""}${cls ? ` ${cls}` : ""}`}
        value={value}
        rows={Math.min(rows, 3)}
        placeholder={placeholder}
        disabled={disabled}
        maxLength={maxLength}
        name={name}
        aria-label={ariaLabel}
        autofocus={autoFocus || undefined}
        spellcheck
        onInput={(e) => {
          autoGrow();
          onInput(e.currentTarget.value);
        }}
        onKeyDown={handleKey}
        onFocus={onFocus}
        onBlur={onBlur}
      />
    );
  }
  // built through h(): the JSX typings of <input> discriminate on a literal `type`
  const attrs: LooseInputHTMLAttributes = {
    class: `field-input${invalid ? " is-invalid" : ""}${cls ? ` ${cls}` : ""}`,
    type,
    value,
    placeholder,
    disabled,
    maxlength: maxLength,
    name,
    "aria-label": ariaLabel,
    autofocus: autoFocus || undefined,
    spellcheck: type === "text",
    autocomplete: "off",
    onInput: (e) => onInput((e.currentTarget as HTMLInputElement).value),
    onKeyDown: handleKey,
    onFocus,
    onBlur,
  };
  return h("input", attrs);
}

export function Field({ label, hint, error, children, row, class: cls }: { label: string; hint?: string; error?: string; children: ComponentChild; row?: boolean; class?: string }) {
  return (
    <label class={`field${row ? " is-row" : ""}${cls ? ` ${cls}` : ""}`}>
      <span class="field-label">{label}</span>
      <span class="field-body">
        {children}
        {error ? <span class="field-hint is-error">{error}</span> : hint ? <span class="field-hint">{hint}</span> : null}
      </span>
    </label>
  );
}

export function Select({ value, options, onChange, disabled, label }: { value: string; options: SegmentOption[]; onChange: (next: string) => void; disabled?: boolean; label?: string }) {
  const ref = useRef<HTMLSelectElement>(null);
  // an empty value is applied before its option exists and leaves the select blank; re-apply once the DOM is complete
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.value !== value) el.value = value;
  });
  return (
    <span class={`select${disabled ? " is-disabled" : ""}`}>
      <select ref={ref} value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" size={14} />
    </span>
  );
}

/* ── misc ── */

export function Spinner({ size = 14 }: { size?: number }) {
  return <span class="spinner" style={{ width: size + "px", height: size + "px" }} aria-hidden="true" />;
}
