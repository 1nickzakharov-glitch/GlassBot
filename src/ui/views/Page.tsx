// Page scaffold for the secondary screens: title row with actions on top of a canvas, content on white cards.
import type { ComponentChild } from "preact";
import { Icon, type IconLike } from "../components/Icon.tsx";

export function Page({ title, subtitle, actions, children, wide }: { title: ComponentChild; subtitle?: ComponentChild; actions?: ComponentChild; children: ComponentChild; wide?: boolean }) {
  return (
    <div class={`page${wide ? " is-wide" : ""}`}>
      <header class="page-head">
        <div class="page-head-text">
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {actions ? <div class="page-actions">{actions}</div> : null}
      </header>
      <div class="page-body">{children}</div>
    </div>
  );
}

/** Titled block of a page: heading row, then content on a white card. */
export function Section({ title, aside, children, flush }: { title: ComponentChild; aside?: ComponentChild; children: ComponentChild; flush?: boolean }) {
  return (
    <section class="section">
      <div class="section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      <div class={`section-body${flush ? " is-flush" : ""}`}>{children}</div>
    </section>
  );
}

/** A label above a setting; the control sits on the right (`aside`) or below. */
export function Row({ title, text, children, stacked }: { title: ComponentChild; text?: ComponentChild; children?: ComponentChild; stacked?: boolean }) {
  return (
    <div class={`row${stacked ? " is-stacked" : ""}`}>
      <div class="row-text">
        <div class="row-title">{title}</div>
        {text ? <div class="row-sub">{text}</div> : null}
      </div>
      {children ? <div class="row-aside">{children}</div> : null}
    </div>
  );
}

/** Empty state: icon, a line of text, an optional action. */
export function Blank({ icon, title, text, action }: { icon: IconLike; title: ComponentChild; text?: ComponentChild; action?: ComponentChild }) {
  return (
    <div class="blank">
      <span class="blank-icon" aria-hidden="true">
        <Icon name={icon} size={22} stroke={1.6} />
      </span>
      <div class="blank-title">{title}</div>
      {text ? <div class="blank-text">{text}</div> : null}
      {action ? <div class="blank-action">{action}</div> : null}
    </div>
  );
}
