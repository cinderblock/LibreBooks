// Renders every open window, showing only the active one. Hidden windows stay
// mounted, so switching back finds the half-written check exactly as it was.
// Each window has its own error boundary: one broken screen doesn't take the
// others (and their unsaved work) down with it. Most windows' code loads
// lazily (see ~/windows/catalog): until it arrives the window shows
// `WindowLoading`, which stays blank for the first moment.
//
// The window coming forward animates by how it got there (`data-enter`): a new
// one arrives, one revealed by closing another comes back, any other switch
// just fades. The CSS (shell.module.css) gives each its phone and desktop look.

import { Alert, Button, Stack, Text } from '@mantine/core';
import { Component, memo, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { NotFound } from '~/screens/Placeholder';
import { prefetchWindows, WINDOW_KINDS } from '~/windows/catalog';
import { WindowLoading } from '~/windows/lazyWindow';
import type { WindowDesc } from '~/windows/model';
import { WindowProvider, useNotFound, useWindowActions, useWindowsSelector } from '~/windows/WindowsProvider';
import classes from './shell.module.css';

class WindowErrorBoundary extends Component<{ children: ReactNode; onClose(): void }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <Stack p="md">
        <Alert color="red" title="This window hit a problem">
          <Text size="sm" mb="sm">
            {this.state.error.message}
          </Text>
          <Button size="xs" variant="light" color="red" onClick={this.props.onClose}>
            Close window
          </Button>
        </Alert>
      </Stack>
    );
  }
}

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
 * element is kept while `desc` is the same): only what reads `useWindow().isActive`.
 */
const WindowSlot = memo(function WindowSlot({ desc, active, enter }: { desc: WindowDesc; active: boolean; enter: Enter | undefined }) {
  const { close } = useWindowActions();
  const contents = useMemo(() => WINDOW_KINDS[desc.kind].render(desc), [desc]);
  return (
    <div className={classes.window} hidden={!active} data-window={desc.key} data-enter={(active && enter) || undefined} aria-hidden={!active}>
      <WindowProvider desc={desc} isActive={active}>
        <WindowErrorBoundary onClose={() => close(desc.key, { force: true })}>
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
