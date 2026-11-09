// Renders every open window, showing only the active one. Hidden windows stay
// mounted, so switching back finds the half-written check exactly as it was.
// Each window has its own error boundary (WindowError.tsx): one broken screen
// doesn't take the others (and their unsaved work) down with it, and a window
// whose code didn't download says how to recover. Most windows' code loads
// lazily (see ~/windows/catalog): until it arrives the window shows
// `WindowLoading`, which stays blank for the first moment.
//
// The window coming forward animates by how it got there (`data-enter`): a new
// one arrives, one revealed by closing another comes back, any other switch
// just fades. The CSS (shell.module.css) gives each its phone and desktop look.

import { memo, Suspense, useEffect, useMemo, useRef } from 'react';
import { NotFound } from '~/screens/Placeholder';
import { prefetchWindows, WINDOW_KINDS } from '~/windows/catalog';
import { WindowLoading } from '~/windows/lazyWindow';
import type { WindowDesc } from '~/windows/model';
import { WindowProvider, useNotFound, useWindowActions, useWindowsSelector } from '~/windows/WindowsProvider';
import classes from './shell.module.css';
import { WindowErrorBoundary } from './WindowError';

type Enter = 'open' | 'back' | 'switch';

/** How the active window came forward, from what was open and active before. */
function useEnter(active: string | null, keys: readonly string[]): Enter | undefined {
  const prev = useRef<{ active: string | null; keys: readonly string[] } | null>(null);
  const last = useRef<{ active: string | null; enter: Enter | undefined }>({ active: null, enter: undefined });
  const p = prev.current;
  if (active !== last.current.active) {
    // The first window of the session doesn't animate: there's nothing it came from.
    const enter: Enter | undefined = !p || !p.active ? undefined : !p.keys.includes(active ?? '') ? 'open' : p.active && !keys.includes(p.active) ? 'back' : 'switch';
    last.current = { active, enter };
  }
  useEffect(() => {
    prev.current = { active, keys };
  });
  return last.current.enter;
}

/**
 * One window. Memoised: a window re-renders when it is shown, hidden or its
 * description changes, not every time another window opens, retitles itself or
 * turns dirty. Showing or hiding it doesn't redraw its contents either (the
 * element is kept while `desc` is the same, and the window's context only changes with `desc`).
 */
const WindowSlot = memo(function WindowSlot({ desc, active, enter }: { desc: WindowDesc; active: boolean; enter: Enter | undefined }) {
  const { close } = useWindowActions();
  const contents = useMemo(() => WINDOW_KINDS[desc.kind].render(desc), [desc]);
  return (
    <div className={classes.window} hidden={!active} data-window={desc.key} data-enter={(active && enter) || undefined} aria-hidden={!active}>
      <WindowProvider desc={desc} isActive={active}>
        <WindowErrorBoundary windowKey={desc.key} onClose={() => close(desc.key, { force: true })}>
          <Suspense fallback={<WindowLoading />}>{contents}</Suspense>
        </WindowErrorBoundary>
      </WindowProvider>
    </div>
  );
});

export function WindowHost() {
  // Not titles or dirty flags: a window retitling itself doesn't redraw the host.
  const state = useWindowsSelector((s) => ({ windows: s.windows, active: s.active }));
  const notFound = useNotFound();
  const enter = useEnter(state.active, state.windows.map((w) => w.key));
  // Once the first screen is up, fetch the other windows' code in idle moments.
  useEffect(() => prefetchWindows(), []);
  return (
    <div className={classes.host}>
      {notFound && (
        <div className={classes.window}>
          <NotFound />
        </div>
      )}
      {state.windows.map((desc) => {
        const active = desc.key === state.active && !notFound;
        return <WindowSlot key={desc.key} desc={desc} active={active} enter={active ? enter : undefined} />;
      })}
    </div>
  );
}
