// Skip re-rendering a component when only its event handlers changed.
//
// Forms pass handlers as inline arrows (`onClose={() => setOpen(false)}`), which
// are new functions on every render, so `memo` alone never skips anything: a
// keystroke in a form's memo re-rendered every closed dialog and the whole line
// grid. `withStableHandlers` gives the component stable stand-ins that call the
// latest handler, and memoises it on everything else.
//
// Only for components whose function props are handlers, called in response to
// something. A render prop (a function the component calls while rendering)
// would go stale: the component wouldn't re-render when it changed.

import { memo, useRef, type ComponentType, type ReactNode } from 'react';

type AnyFn = (...args: unknown[]) => unknown;

/** Stable stand-ins for `props`' function props, each calling the latest one. */
export function useStableHandlers<P extends object>(props: P): P {
  const latest = useRef(props);
  latest.current = props;
  const stand = useRef(new Map<string, AnyFn>());
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (typeof v !== 'function') {
      out[k] = v;
      continue;
    }
    let f = stand.current.get(k);
    if (!f) {
      f = (...args: unknown[]) => (latest.current as Record<string, AnyFn>)[k]?.(...args);
      stand.current.set(k, f);
    }
    out[k] = f;
  }
  return out as P;
}

export function withStableHandlers<P extends object>(component: ComponentType<P>): (props: P) => ReactNode {
  const Inner = memo(component) as unknown as ComponentType<P>;
  function StableHandlers(props: P) {
    const stable = useStableHandlers(props);
    return <Inner {...stable} />;
  }
  StableHandlers.displayName = `Stable(${component.displayName ?? component.name})`;
  return StableHandlers;
}
