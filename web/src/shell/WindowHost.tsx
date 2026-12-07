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
//
// That is the "One Window" view (and the phone's). In QBD's "Multiple Windows"
// view (`layout="floating"`) every window is shown in a frame of its own in the
// workspace, overlapping in the order last used; only the top one is active
// (keys and shortcuts go to it). Frames move by their title bar, resize from
// their edges, minimize to a bar along the bottom and maximize to fill the
// workspace. Where each stands is kept in the shell's frame store.

import { ActionIcon, CloseButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCopy, IconExternalLink, IconMinus, IconSquare } from '@tabler/icons-react';
import { memo, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { openNewWindow } from '~/lib/newWindow';
import { NotFound } from '~/screens/Placeholder';
import { prefetchWindows, windowTitle, WINDOW_KINDS } from '~/windows/catalog';
import { clampRect, resize, type Edge, type Frame, type Rect } from '~/windows/frames';
import { WindowLoading } from '~/windows/lazyWindow';
import type { WindowDesc } from '~/windows/model';
import { WindowProvider, useNotFound, useWindowActions, useWindowsGetter, useWindowsSelector } from '~/windows/WindowsProvider';
import { FrameStoreContext, useMinimizedKeys, type FrameStore } from './frameStore';
import classes from './shell.module.css';
import { WindowErrorBoundary } from './WindowError';

export type Enter = 'open' | 'back' | 'switch';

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
export const WindowSlot = memo(function WindowSlot({
  desc,
  active,
  shown = active,
  enter,
}: {
  desc: WindowDesc;
  /** The window keys and shortcuts go to. */
  active: boolean;
  /** On screen (in the tabs view only the active window is). */
  shown?: boolean;
  enter: Enter | undefined;
}) {
  const { close } = useWindowActions();
  const contents = useMemo(() => WINDOW_KINDS[desc.kind].render(desc), [desc]);
  return (
    <div className={classes.window} hidden={!shown} data-window={desc.key} data-enter={(active && enter) || undefined} aria-hidden={!shown}>
      <WindowProvider desc={desc} isActive={active}>
        <WindowErrorBoundary windowKey={desc.key} onClose={() => close(desc.key, { force: true })}>
          <Suspense fallback={<WindowLoading />}>{contents}</Suspense>
        </WindowErrorBoundary>
      </WindowProvider>
    </div>
  );
});

/** How the desktop shows its windows: QBD's View → One Window (tabs) or Multiple Windows (frames). */
export type HostLayout = 'tabs' | 'floating';

/**
 * Every open window, in the order opened (so switching views or windows never
 * moves one in the DOM, which would remount it and lose its unsaved work).
 * Each sits in a `WindowFrame`: in the tabs view an invisible box filling the
 * host, in the floating view a movable, resizable frame with a title bar.
 */
export function WindowHost({ layout = 'tabs' }: { layout?: HostLayout }) {
  // Not titles or dirty flags: a window retitling itself doesn't redraw the host.
  const state = useWindowsSelector((s) => ({ windows: s.windows, active: s.active, mru: s.mru }));
  const notFound = useNotFound();
  const enter = useEnter(state.active, state.windows.map((w) => w.key));
  const floating = layout === 'floating';
  const ref = useFloatingWorkspace(floating, state.windows, state.mru, state.active);
  // Once the first screen is up, fetch the other windows' code in idle moments.
  useEffect(() => prefetchWindows(), []);
  const z = new Map(state.mru.map((k, i) => [k, state.mru.length - i]));
  return (
    <div ref={ref} className={classes.host} data-layout={layout}>
      {notFound && (
        <div className={classes.window} data-not-found>
          <NotFound />
        </div>
      )}
      {state.windows.map((desc) => {
        const active = desc.key === state.active && !notFound;
        return <WindowFrame key={desc.key} desc={desc} layout={layout} active={active} z={z.get(desc.key) ?? 0} enter={active && !floating ? enter : undefined} />;
      })}
      {floating && <MinimizedBar />}
    </div>
  );
}

/**
 * Measures the workspace for the frame store and keeps the frames in step with
 * the window list. Does nothing in the tabs view.
 */
function useFloatingWorkspace(floating: boolean, windows: readonly WindowDesc[], mru: readonly string[], active: string | null): RefObject<HTMLDivElement | null> {
  const store = useContext(FrameStoreContext);
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ windows, mru });
  latest.current = { windows, mru };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!floating || !store || !el) return;
    const measure = () => {
      store.setArea({ w: el.clientWidth, h: el.clientHeight });
      store.sync(latest.current.windows, latest.current.mru);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [floating, store]);
  useLayoutEffect(() => {
    if (floating && store) store.sync(windows, mru);
  }, [floating, store, windows, mru]);
  // A window brought forward (the Window menu, Ctrl+Tab, the palette) comes back from the minimized bar.
  useEffect(() => {
    if (floating && store && active) store.setMinimized(active, false);
  }, [floating, store, active]);
  return ref;
}

const NO_FRAMES = () => () => {};

/** This window's frame, or nothing in the tabs view. */
function useFrameOf(store: FrameStore | null, key: string | null): Frame | undefined {
  return useSyncExternalStore(store?.subscribe ?? NO_FRAMES, () => (store && key ? store.get()[key] : undefined));
}

/**
 * Follows the pointer from a press on a title bar or an edge until release,
 * moving the frame's element directly (no re-render while dragging), then
 * hands the final rectangle to `done`.
 */
function drag(e: ReactPointerEvent, el: HTMLElement, next: (dx: number, dy: number) => Rect, done: (r: Rect) => void) {
  if (e.button !== 0) return;
  // No text selection, and focus stays where it is (the window comes forward on the press anyway).
  e.preventDefault();
  const handle = e.currentTarget as HTMLElement;
  const sx = e.clientX;
  const sy = e.clientY;
  let last: Rect | null = null;
  handle.setPointerCapture(e.pointerId);
  el.setAttribute('data-dragging', '');
  const move = (ev: PointerEvent) => {
    last = next(ev.clientX - sx, ev.clientY - sy);
    el.style.left = `${last.x}px`;
    el.style.top = `${last.y}px`;
    el.style.width = `${last.w}px`;
    el.style.height = `${last.h}px`;
  };
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    el.removeAttribute('data-dragging');
    if (last) done(last);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function FrameBar({ desc, frame, store, el, title, dirty }: { desc: WindowDesc; frame: Frame; store: FrameStore; el: RefObject<HTMLDivElement | null>; title: string; dirty: boolean }) {
  const windows = useWindowActions();
  const getWindows = useWindowsGetter();
  const minimize = () => {
    store.setMinimized(desc.key, true);
    // The next window down comes forward, as QBD does.
    const frames = store.get();
    const next = getWindows().mru.find((k) => k !== desc.key && frames[k] && !frames[k]!.minimized);
    if (next) windows.activate(next);
  };
  const onPress = (e: ReactPointerEvent) => {
    if (frame.maximized || !el.current) return;
    drag(e, el.current, (dx, dy) => clampRect({ ...frame, x: frame.x + dx, y: frame.y + dy }, store.area()), (r) => store.setRect(desc.key, r));
  };
  // The buttons are pressed, not dragged, and clicking one twice doesn't maximize.
  const own = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <div className={classes.frameBar} onPointerDown={onPress} onDoubleClick={() => store.toggleMaximized(desc.key)}>
      {dirty && <span className={classes.dirtyDot} aria-label="Unsaved changes" />}
      <span className={classes.frameTitle}>{title}</span>
      <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Pop out ${title}`} onDoubleClick={own} onPointerDown={own} onClick={() => popOut(desc, dirty, windows.base, () => windows.close(desc.key, { force: true }))}>
        <IconExternalLink size={14} />
      </ActionIcon>
      <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Minimize ${title}`} onDoubleClick={own} onPointerDown={own} onClick={minimize}>
        <IconMinus size={14} />
      </ActionIcon>
      <ActionIcon variant="subtle" color="gray" size="sm" aria-label={frame.maximized ? `Restore ${title}` : `Maximize ${title}`} onDoubleClick={own} onPointerDown={own} onClick={() => store.toggleMaximized(desc.key)}>
        {frame.maximized ? <IconCopy size={13} /> : <IconSquare size={12} />}
      </ActionIcon>
      <CloseButton size="sm" aria-label={`Close ${title}`} onPointerDown={own} onDoubleClick={own} onClick={() => windows.close(desc.key)} />
    </div>
  );
}

/**
 * Pop a window out into a window of its own (a new LibreBooks window in the
 * desktop app, a new tab in a browser), opened at the same place. Its unsaved
 * changes can't travel with it, so a window with some stays until they're
 * saved or discarded.
 */
export function popOut(desc: WindowDesc, dirty: boolean, base: string, closeHere: () => void): void {
  if (dirty) {
    notifications.show({ color: 'orange', title: 'Save first', message: 'This window has unsaved changes. Save or discard them, then pop it out.' });
    return;
  }
  openNewWindow(`${base}${desc.path}`);
  closeHere();
}

const WindowFrame = memo(function WindowFrame({ desc, layout, active, z, enter }: { desc: WindowDesc; layout: HostLayout; active: boolean; z: number; enter: Enter | undefined }) {
  const floating = layout === 'floating';
  const store = useContext(FrameStoreContext);
  const frame = useFrameOf(store, floating ? desc.key : null);
  const { activate } = useWindowActions();
  const title = useWindowsSelector((s) => windowTitle(desc, s.titles), Object.is);
  const dirty = useWindowsSelector((s) => !!s.dirty[desc.key], Object.is);
  const el = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const shown = floating ? !!frame && !frame.minimized : active;

  // Coming forward from the keyboard or a menu, a frame takes focus back where it was in it.
  useEffect(() => {
    const root = el.current;
    if (!floating || !active || !root || root.contains(document.activeElement)) return;
    const target = lastFocus.current?.isConnected && root.contains(lastFocus.current) ? lastFocus.current : root;
    target.focus({ preventScroll: true });
  }, [floating, active]);

  const style: CSSProperties | undefined =
    floating && frame ? (frame.maximized ? { zIndex: z } : { left: frame.x, top: frame.y, width: frame.w, height: frame.h, zIndex: z }) : undefined;
  return (
    <div
      ref={el}
      className={classes.frame}
      hidden={!shown}
      style={style}
      data-frame={desc.key}
      data-floating={floating || undefined}
      data-active={active || undefined}
      data-maximized={frame?.maximized || undefined}
      role={floating ? 'group' : undefined}
      aria-label={floating ? title : undefined}
      tabIndex={floating ? -1 : undefined}
      onPointerDownCapture={floating && !active ? () => activate(desc.key) : undefined}
      onFocusCapture={floating ? (e) => (lastFocus.current = e.target as HTMLElement) : undefined}
    >
      {floating && frame && store && <FrameBar desc={desc} frame={frame} store={store} el={el} title={title} dirty={dirty} />}
      <div className={classes.frameBody}>
        <WindowSlot desc={desc} active={active} shown={shown} enter={enter} />
      </div>
      {floating &&
        frame &&
        store &&
        !frame.maximized &&
        EDGES.map((edge) => (
          <div
            key={edge}
            className={classes.grip}
            data-edge={edge}
            aria-hidden
            onPointerDown={(e) => el.current && drag(e, el.current, (dx, dy) => resize(frame, edge, dx, dy, store.area()), (r) => store.setRect(desc.key, r, desc.kind))}
          />
        ))}
    </div>
  );
});

/** The minimized windows, as buttons along the bottom of the workspace; one restores and brings its window forward. */
function MinimizedBar() {
  const store = useContext(FrameStoreContext);
  const keys = useMinimizedKeys();
  const { activate } = useWindowActions();
  // Lines of "key<TAB>title": a string, so the bar redraws only when one of them changes.
  const lines = useWindowsSelector(
    (s) =>
      keys
        .split('\n')
        .filter(Boolean)
        .flatMap((k) => {
          const w = s.windows.find((x) => x.key === k);
          return w ? [`${k}\t${windowTitle(w, s.titles)}`] : [];
        })
        .join('\n'),
    Object.is,
  );
  if (!lines || !store) return null;
  return (
    <div className={classes.minimized} role="toolbar" aria-label="Minimized windows">
      {lines.split('\n').map((line) => {
        const [key, title] = line.split('\t') as [string, string];
        return (
          <button
            key={key}
            type="button"
            className={classes.minimizedItem}
            aria-label={`Restore ${title}`}
            onClick={() => {
              store.setMinimized(key, false);
              activate(key);
            }}
          >
            {title}
          </button>
        );
      })}
    </div>
  );
}
