// The open-window list, wired to the router: the URL names the active window,
// visiting a URL opens (or brings forward) its window, and switching windows
// navigates. Closing a window with unsaved changes asks first.
//
// The list lives in a small store rather than React state, so a component can
// subscribe to just the part it shows (`useWindowsSelector`): the tab strip to
// the tabs, the icon rail to the active window's kind, the menu bar to nothing.
// Opening a window or typing into one (its dirty flag) then re-renders only
// what changed, not the whole shell.

import { Button, Group, Modal, Text } from '@mantine/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useShortcut } from '~/keyboard/KeyboardProvider';
import { activeWindow, EMPTY_WINDOWS, windowsReducer, type WindowDesc, type WindowsAction, type WindowsState } from './model';
import { parseWindowPath, paths } from './paths';

export interface WindowsApi {
  state: WindowsState;
  /** Company base path: `/c/<id>`. */
  base: string;
  /** Open (or bring forward) the window for a company-relative path. */
  open(path: string): void;
  /** Show `path` in place of window `key` (same tab position), as QBD's Previous / Next do. */
  replace(key: string, path: string): void;
  activate(key: string): void;
  /** Close; asks first when the window has unsaved changes unless `force`. */
  close(key: string, opts?: { force?: boolean }): void;
  cycle(delta: 1 | -1): void;
  setDirty(key: string, dirty: boolean): void;
  setTitle(key: string, title: string): void;
  /** The path the URL had when it matched no window (for a "not found" view). */
  notFound: string | null;
  /**
   * Phones' Back: a window showing a sub-view (a centre's detail) handles it
   * first; otherwise Back closes the window.
   */
  back(key: string): void;
  setBackHandler(key: string, handler: (() => void) | null): void;
}

/** The window manager's functions, without its state: stable for the company's lifetime. */
export type WindowActions = Omit<WindowsApi, 'state' | 'notFound'>;

interface WindowsStore {
  get(): WindowsState;
  dispatch(action: WindowsAction): void;
  subscribe(listener: () => void): () => void;
}

function createWindowsStore(): WindowsStore {
  let state = EMPTY_WINDOWS;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    dispatch(action) {
      const next = windowsReducer(state, action);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const WindowsContext = createContext<WindowsApi | null>(null);
const WindowActionsContext = createContext<WindowActions | null>(null);
const WindowsStoreContext = createContext<WindowsStore | null>(null);
const NotFoundContext = createContext<string | null>(null);

/** The path the URL had when it matched no window (for a "not found" view). */
export function useNotFound(): string | null {
  return useContext(NotFoundContext);
}

/** Same arrays / plain objects, compared one level down. */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * The part of the window list a component shows: it re-renders only when
 * `select`'s result changes (compared with `isEqual`, shallowly by default, so
 * a selector may build a small object or array). `select` should be pure.
 */
export function useWindowsSelector<T>(select: (state: WindowsState) => T, isEqual: (a: T, b: T) => boolean = shallowEqual): T {
  const store = useContext(WindowsStoreContext);
  if (!store) throw new Error('useWindowsSelector outside <WindowsProvider>');
  const last = useRef<{ state: WindowsState; select: (s: WindowsState) => T; value: T } | null>(null);
  const getSnapshot = () => {
    const state = store.get();
    const l = last.current;
    if (l && l.state === state && l.select === select) return l.value;
    const value = select(state);
    // Keep the previous result when it's equal, so React sees no change.
    const kept = l && isEqual(l.value, value) ? l.value : value;
    last.current = { state, select, value: kept };
    return kept;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot);
}

/** Reads the window list when called, without subscribing (for event handlers). */
export function useWindowsGetter(): () => WindowsState {
  const store = useContext(WindowsStoreContext);
  if (!store) throw new Error('useWindowsGetter outside <WindowsProvider>');
  return store.get;
}

/**
 * The open windows and the functions on them. Re-renders on every window
 * change (a title, a dirty flag…): prefer `useWindowsSelector` for what you
 * show and `useWindowActions` for what you do.
 */
export function useWindows(): WindowsApi {
  const v = useContext(WindowsContext);
  if (!v) throw new Error('useWindows outside <WindowsProvider>');
  return v;
}

/**
 * Just the functions (open, close…), which never change: for a component that
 * opens windows but doesn't show the window list, so it doesn't re-render each
 * time another window opens or changes.
 */
export function useWindowActions(): WindowActions {
  const v = useContext(WindowActionsContext);
  if (!v) throw new Error('useWindowActions outside <WindowsProvider>');
  return v;
}

/** Shorthand: a function that opens a company-relative path as a window. */
export function useOpenWindow(): (path: string) => void {
  return useWindowActions().open;
}

export function WindowsProvider({ base, children }: { base: string; children: ReactNode }) {
  const [store] = useState(createWindowsStore);
  const state = useSyncExternalStore(store.subscribe, store.get);
  const dispatch = store.dispatch;
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const backHandlers = useRef(new Map<string, () => void>());

  const rel = location.pathname.startsWith(base) ? location.pathname.slice(base.length) + location.search : null;

  /**
   * The URL this provider set itself to follow the active window. When that
   * navigation lands it must not "open" the window again: by then a second
   * Ctrl+F6 may already have moved on, and re-opening would pull focus back.
   */
  const followed = useRef<string | null>(null);

  // URL → window.
  useEffect(() => {
    if (rel === null) return;
    if (followed.current !== null && rel === followed.current) {
      followed.current = null;
      return;
    }
    followed.current = null;
    const desc = parseWindowPath(rel);
    if (desc) {
      setNotFound(null);
      dispatch({ type: 'open', desc });
    } else setNotFound(rel);
  }, [rel]);

  // Active window → URL (after Ctrl+Tab, or closing the active window).
  const active = activeWindow(state);
  // Only after a window has existed: on first render the URL's window is still being opened.
  const hadWindows = useRef(false);
  if (state.windows.length > 0) hadWindows.current = true;
  useEffect(() => {
    if (!active) {
      // Never leave the user with nothing: closing the last window shows Home.
      if (hadWindows.current && state.windows.length === 0) navigate(`${base}${paths.home()}`, { replace: true });
      return;
    }
    const target = `${base}${active.path}`;
    if (target !== location.pathname + location.search) {
      followed.current = active.path;
      navigate(target);
    }
    // Only react to the active window changing, not to every location change.
  }, [active?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = useCallback((path: string) => navigate(`${base}${path}`), [base, navigate]);
  const replace = useCallback(
    (key: string, path: string) => {
      const desc = parseWindowPath(path);
      if (desc) dispatch({ type: 'replace', key, desc });
      navigate(`${base}${path}`);
    },
    [base, navigate, dispatch],
  );
  const activate = useCallback((key: string) => dispatch({ type: 'activate', key }), [dispatch]);
  const close = useCallback((key: string, opts: { force?: boolean } = {}) => {
    if (!opts.force && store.get().dirty[key]) setConfirmKey(key);
    else dispatch({ type: 'close', key });
  }, [store, dispatch]);
  const cycle = useCallback((delta: 1 | -1) => dispatch({ type: 'cycle', delta }), [dispatch]);
  const setDirty = useCallback((key: string, dirty: boolean) => dispatch({ type: 'dirty', key, dirty }), [dispatch]);
  const setTitle = useCallback((key: string, title: string) => dispatch({ type: 'title', key, title }), [dispatch]);
  const setBackHandler = useCallback((key: string, handler: (() => void) | null) => {
    if (handler) backHandlers.current.set(key, handler);
    else backHandlers.current.delete(key);
  }, []);
  const back = useCallback(
    (key: string) => {
      const h = backHandlers.current.get(key);
      if (h) h();
      else close(key);
    },
    [close],
  );

  useShortcut('window.next', () => cycle(1));
  useShortcut('window.prev', () => cycle(-1));

  // Leaving the page with unsaved work: let the browser ask.
  const anyDirty = Object.keys(state.dirty).length > 0;
  useEffect(() => {
    if (!anyDirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [anyDirty]);

  const actions = useMemo<WindowActions>(
    () => ({ base, open, replace, activate, close, cycle, setDirty, setTitle, back, setBackHandler }),
    [base, open, replace, activate, close, cycle, setDirty, setTitle, back, setBackHandler],
  );
  const api = useMemo<WindowsApi>(() => ({ ...actions, state, notFound }), [actions, state, notFound]);

  const confirmTitle = confirmKey ? (state.titles[confirmKey] ?? 'this window') : '';
  return (
    <WindowsStoreContext.Provider value={store}>
    <NotFoundContext.Provider value={notFound}>
    <WindowActionsContext.Provider value={actions}>
    <WindowsContext.Provider value={api}>
      {children}
      <Modal opened={confirmKey !== null} onClose={() => setConfirmKey(null)} title="Unsaved changes" centered>
        <Text mb="lg">
          <b>{confirmTitle}</b> has changes that haven't been saved. Close it and discard them?
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={() => setConfirmKey(null)} data-autofocus>
            Keep editing
          </Button>
          <Button
            color="red"
            onClick={() => {
              if (confirmKey) dispatch({ type: 'close', key: confirmKey });
              setConfirmKey(null);
            }}
          >
            Discard changes
          </Button>
        </Group>
      </Modal>
    </WindowsContext.Provider>
    </WindowActionsContext.Provider>
    </NotFoundContext.Provider>
    </WindowsStoreContext.Provider>
  );
}

// ---- per-window context -------------------------------------------------------

export interface WindowApi {
  desc: WindowDesc;
  /** Whether this window is the one showing, as of reading it. Changing it re-renders nothing. */
  readonly isActive: boolean;
  /** For shortcut `enabled` checks that must be live, not render-time. */
  isActiveNow(): boolean;
  setDirty(dirty: boolean): void;
  setTitle(title: string): void;
  close(opts?: { force?: boolean }): void;
  /** Claim the phone's Back button while a sub-view is showing (null releases it). */
  setBackHandler(handler: (() => void) | null): void;
}

const WindowContext = createContext<WindowApi | null>(null);

export function WindowProvider({ desc, isActive, children }: { desc: WindowDesc; isActive: boolean; children: ReactNode }) {
  const w = useWindowActions();
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  const { key } = desc;
  const value = useMemo<WindowApi>(
    () => ({
      desc,
      // Read when asked, not a dependency: showing or hiding a window must not redraw everything inside it.
      get isActive() {
        return activeRef.current;
      },
      isActiveNow: () => activeRef.current,
      setDirty: (d) => w.setDirty(key, d),
      setTitle: (t) => w.setTitle(key, t),
      close: (opts) => w.close(key, opts),
      setBackHandler: (h) => w.setBackHandler(key, h),
    }),
    // w is stable; desc is what changes. Not isActive (see above).
    [desc, key, w],
  );
  useShortcut('window.close', () => w.close(key), { enabled: () => activeRef.current });
  return <WindowContext.Provider value={value}>{children}</WindowContext.Provider>;
}

export function useWindow(): WindowApi {
  const v = useContext(WindowContext);
  if (!v) throw new Error('useWindow outside a window');
  return v;
}

/** `useShortcut` limited to when this window is the active one. */
export function useWindowEnabled(): () => boolean {
  return useWindow().isActiveNow;
}
