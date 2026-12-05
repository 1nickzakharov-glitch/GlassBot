// Component memoization without pulling in preact/compat.
// Preact re-renders children whenever the parent renders; these helpers skip work when nothing relevant changed.
import { Component } from "preact";
import type { ComponentChild, ComponentType } from "preact";

export function shallowEqual(a: object, b: object): boolean {
  if (a === b) return true;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) {
    if (!Object.hasOwn(y, k) || x[k] !== y[k]) return false;
  }
  return true;
}

/** Like React.memo: `equal` returns true when the two prop sets should render the same output. */
export function memo<P extends object>(render: (props: P) => ComponentChild, equal?: (prev: P, next: P) => boolean): ComponentType<P> {
  class Memoized extends Component<P> {
    override shouldComponentUpdate(next: P): boolean {
      return equal ? !equal(this.props, next) : !shallowEqual(this.props, next);
    }
    override render(): ComponentChild {
      return render(this.props);
    }
  }
  Memoized.displayName = render.name || "Memo";
  return Memoized as unknown as ComponentType<P>;
}
