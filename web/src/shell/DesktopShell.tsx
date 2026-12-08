// Desktop layout: QBD's menu bar across the top, the icon bar down the left,
// and the open windows either as tabs over the active window (QBD's View → One
// Window) or as overlapping frames in the workspace (View → Multiple Windows),
// the user's choice, kept per device.
//
// Only the parts that show the window list subscribe to it (the tab strip, the
// rail's highlight, the Window menu's list while it's open), so opening a
// window or typing into one doesn't redraw the menu bar's nine menus.

import { CloseButton, Kbd, Menu, Menubar, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconCheck, IconSearch } from '@tabler/icons-react';
import { useDesktopView, usePreviewPane, type DesktopView } from '~/lib/prefs';
import { PreviewPane } from '~/preview/PreviewPane';
import { createPreviewStore, PreviewStoreContext } from '~/preview/previewStore';
import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { LiveStatus } from '~/api/context';
import { useComboHint, useShortcutCatalog } from '~/keyboard/KeyboardProvider';
import type { CommandId } from '~/keyboard/commands';
import { windowTitle } from '~/windows/catalog';
import type { WindowsState } from '~/windows/model';
import { useWindowActions, useWindowsGetter, useWindowsSelector } from '~/windows/WindowsProvider';
import { FixtureBadge, LiveIndicator, NAV_ICONS, ThemeToggle } from './chrome';
import type { RunCommand } from './GlobalCommands';
import { useIsAdmin } from '~/api/hooks';
import { MENUS, NAV_ITEMS, visibleEntries, type MenuItem } from './menus';
import { palette } from './palette';
import { useMenuPrefs } from './useMenuPrefs';
import { UserMenu } from './UserMenu';
import { createFrameStore, FrameStoreContext, useFrameStore, type Arrangement } from './frameStore';
import { popOut, WindowHost } from './WindowHost';
import classes from './shell.module.css';
import { AlphaBadge } from '~/alpha/AlphaNotice';
import { FeedbackButton } from '~/feedback/FeedbackMode';
import { dropdown } from '~/theme';

function Hint({ command }: { command?: CommandId }) {
  const hint = useComboHint(command ?? 'palette.open');
  return command && hint ? (
    <Text size="xs" c="dimmed">
      {hint}
    </Text>
  ) : null;
}

function Item({ item, run }: { item: MenuItem; run: RunCommand }) {
  const { open } = useWindowActions();
  return (
    <Menu.Item
      rightSection={<Hint command={item.command} />}
      c={item.todo ? 'dimmed' : undefined}
      onClick={() => (item.path ? open(item.path) : item.command ? run(item.command) : undefined)}
    >
      {item.label}
    </Menu.Item>
  );
}

/** The tab strip's view of the window list (not the MRU order, which it doesn't show). */
const selectTabs = (s: WindowsState) => ({ windows: s.windows, titles: s.titles, dirty: s.dirty, active: s.active });

/** The Window menu's items: rendered only while the menu is open, so only then subscribed. */
function WindowMenuItems({ view }: { view: DesktopView }) {
  const windows = useWindowActions();
  const state = useWindowsSelector(selectTabs);
  const frames = useFrameStore();
  const getWindows = useWindowsGetter();
  const floating = view === 'multiple';
  // Cascade stacks them as they are stacked now (the window in front stays in front); tiles go in the order opened.
  const arrange = (how: Arrangement) => {
    const s = getWindows();
    frames.arrange(how, how === 'cascade' ? [...s.mru].reverse() : s.windows.map((w) => w.key));
  };
  const active = state.windows.find((w) => w.key === state.active);
  return (
    <>
      <Menu.Item disabled={!floating} onClick={() => arrange('tile-vertical')}>
        Tile Vertically
      </Menu.Item>
      <Menu.Item disabled={!floating} onClick={() => arrange('tile-horizontal')}>
        Tile Horizontally
      </Menu.Item>
      <Menu.Item disabled={!floating} onClick={() => arrange('cascade')}>
        Cascade
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item disabled={!active} onClick={() => active && popOut(active, !!state.dirty[active.key], windows.base, () => windows.close(active.key, { force: true }))}>
        Pop Out Window
      </Menu.Item>
      <Menu.Item rightSection={<Hint command="window.close" />} disabled={!state.active} onClick={() => state.active && windows.close(state.active)}>
        Close Window
      </Menu.Item>
      <Menu.Item disabled={state.windows.length === 0} onClick={() => state.windows.forEach((w) => windows.close(w.key))}>
        Close All
      </Menu.Item>
      <Menu.Item rightSection={<Hint command="window.next" />} onClick={() => windows.cycle(1)}>
        Next Window
      </Menu.Item>
      <Menu.Item rightSection={<Hint command="window.prev" />} onClick={() => windows.cycle(-1)}>
        Previous Window
      </Menu.Item>
      <Menu.Divider />
      <Menu.Label>Open Window List</Menu.Label>
      {state.windows.map((w) => (
        <Menu.Item key={w.key} leftSection={w.key === state.active ? <IconCheck size={14} /> : <span style={{ width: 14 }} />} onClick={() => windows.activate(w.key)}>
          {windowTitle(w, state.titles)}
          {state.dirty[w.key] ? ' •' : ''}
        </Menu.Item>
      ))}
    </>
  );
}

/** QBD's View menu: One Window (tabs) or Multiple Windows (frames), and the preview pane beside the tabs. */
function ViewMenu({ view, setView }: { view: DesktopView; setView(v: DesktopView): void }) {
  const [preview, setPreview] = usePreviewPane();
  const check = (on: boolean) => (on ? <IconCheck size={14} /> : <span style={{ width: 14 }} />);
  return (
    <Menubar.Menu transitionProps={dropdown}>
      <Menubar.Target>View</Menubar.Target>
      <Menubar.Dropdown>
        <Menu.Item leftSection={check(view === 'one')} onClick={() => setView('one')}>
          One Window
        </Menu.Item>
        <Menu.Item leftSection={check(view === 'multiple')} onClick={() => setView('multiple')}>
          Multiple Windows
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item leftSection={check(preview)} disabled={view !== 'one'} onClick={() => setPreview(!preview)}>
          Preview Pane
        </Menu.Item>
      </Menubar.Dropdown>
    </Menubar.Menu>
  );
}

function TopMenu({ run, onShortcuts, view, setView }: { run: RunCommand; onShortcuts(): void; view: DesktopView; setView(v: DesktopView): void }) {
  const { open } = useWindowActions();
  const { format } = useShortcutCatalog();
  const admin = useIsAdmin();
  const prefs = useMenuPrefs();
  return (
    <Menubar trigger="click" aria-label="Main menu">
      <ViewMenu view={view} setView={setView} />
      {MENUS.map((m) => (
        <Menubar.Menu key={m.label} transitionProps={dropdown}>
          <Menubar.Target>{m.label}</Menubar.Target>
          <Menubar.Dropdown>
            {visibleEntries(m.entries, admin, prefs).map((e, i) =>
              'divider' in e ? (
                <Menu.Divider key={`d${i}`} />
              ) : 'children' in e ? (
                <Menu.Sub key={e.label}>
                  <Menu.Sub.Target>
                    <Menu.Sub.Item>{e.label}</Menu.Sub.Item>
                  </Menu.Sub.Target>
                  <Menu.Sub.Dropdown>
                    {e.children.map((c) => (
                      <Item key={c.label} item={c} run={run} />
                    ))}
                  </Menu.Sub.Dropdown>
                </Menu.Sub>
              ) : (
                <Item key={e.label} item={e} run={run} />
              ),
            )}
          </Menubar.Dropdown>
        </Menubar.Menu>
      ))}
      <Menubar.Menu transitionProps={dropdown}>
        <Menubar.Target>Window</Menubar.Target>
        <Menubar.Dropdown>
          <WindowMenuItems view={view} />
        </Menubar.Dropdown>
      </Menubar.Menu>
      <Menubar.Menu transitionProps={dropdown}>
        <Menubar.Target>Help</Menubar.Target>
        <Menubar.Dropdown>
          <Menu.Item rightSection={<Text size="xs" c="dimmed">{format('help.shortcuts').join(' / ')}</Text>} onClick={onShortcuts}>
            Keyboard Shortcuts
          </Menu.Item>
          <Menu.Item onClick={() => open('/company')}>Preferences (keymap, Enter key)</Menu.Item>
          <Menu.Divider />
          <Menu.Label>LibreBooks · MIT licensed</Menu.Label>
        </Menubar.Dropdown>
      </Menubar.Menu>
    </Menubar>
  );
}

function NavRail() {
  const { open } = useWindowActions();
  const activeKind = useWindowsSelector((s) => s.windows.find((w) => w.key === s.active)?.kind);
  return (
    <nav className={classes.rail} aria-label="Navigation">
      {NAV_ITEMS.map((n) => (
        <UnstyledButton
          key={n.label}
          className={classes.railItem}
          data-active={(activeKind && (n.kinds as readonly string[]).includes(activeKind)) || undefined}
          onClick={() => open(n.path)}
        >
          {NAV_ICONS[n.icon]!(22)}
          {n.label}
        </UnstyledButton>
      ))}
    </nav>
  );
}

interface Ghost {
  key: string;
  title: string;
  /** Where it stood among the tabs, so it collapses in place. */
  index: number;
  width: number;
  active: boolean;
}

/**
 * Tabs open by growing into the strip and close by collapsing where they
 * stood, so the neighbours slide over rather than jump. A closed tab lingers as
 * a "ghost" (inert, aria-hidden) for the length of its collapse.
 */
function useTabGhosts(windows: readonly { key: string }[], titles: (key: string) => string, active: string | null) {
  const els = useRef(new Map<string, HTMLDivElement>());
  const widths = useRef(new Map<string, number>());
  const prev = useRef<{ keys: string[]; active: string | null }>({ keys: [], active: null });
  const titleOf = useRef(titles);
  titleOf.current = titles;
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  // Keys there when the strip first drew don't animate in (a reload isn't an "open").
  const initial = useRef<Set<string> | null>(null);
  if (initial.current === null) initial.current = new Set(windows.map((w) => w.key));
  const lastTitles = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    const keys = windows.map((w) => w.key);
    const gone = prev.current.keys.flatMap((k, index) =>
      keys.includes(k) ? [] : [{ key: k, title: lastTitles.current.get(k) ?? '', index, width: widths.current.get(k) ?? 0, active: prev.current.active === k }],
    );
    if (gone.length) setGhosts((g) => [...g.filter((x) => !gone.some((n) => n.key === x.key)), ...gone]);
    // Measure for the next close: the widths as they stand now.
    for (const k of keys) {
      const el = els.current.get(k);
      if (el) widths.current.set(k, el.getBoundingClientRect().width);
      lastTitles.current.set(k, titleOf.current(k));
    }
    prev.current = { keys, active };
  });

  const ref = (key: string) => (el: HTMLDivElement | null) => {
    if (el) els.current.set(key, el);
    else els.current.delete(key);
  };
  const drop = (key: string) => setGhosts((g) => g.filter((x) => x.key !== key));
  return { ghosts, ref, drop, isNew: (key: string) => !initial.current!.has(key) };
}

function WindowTabs() {
  const windows = useWindowActions();
  const state = useWindowsSelector(selectTabs);
  const { ghosts, ref, drop, isNew } = useTabGhosts(state.windows, (k) => {
    const w = state.windows.find((x) => x.key === k);
    return w ? windowTitle(w, state.titles) : '';
  }, state.active);

  const tabs: ReactNode[] = state.windows.map((w) => {
    const title = windowTitle(w, state.titles);
    const active = w.key === state.active;
    return (
      <div
        key={w.key}
        ref={ref(w.key)}
        role="presentation"
        className={classes.tab}
        data-active={active || undefined}
        data-new={isNew(w.key) || undefined}
        title={title}
        onClick={() => windows.activate(w.key)}
        onAuxClick={(e: MouseEvent) => {
          if (e.button === 1) windows.close(w.key);
        }}
      >
        {state.dirty[w.key] && <span className={classes.dirtyDot} aria-label="Unsaved changes" />}
        {/* The tab itself is the title; the close button sits beside it, not inside it. */}
        <span className={classes.tabTitle} role="tab" aria-selected={active} tabIndex={-1}>
          {title}
        </span>
        <CloseButton
          size="xs"
          className={classes.tabClose}
          // A tab strip may hold only tabs: the close button is for the pointer; keys close a window with Ctrl+F4 or the Window menu.
          tabIndex={-1}
          aria-hidden
          aria-label={`Close ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            windows.close(w.key);
          }}
        />
      </div>
    );
  });
  // Ghosts back where they stood (earlier indexes first, so later ones land right).
  for (const g of [...ghosts].sort((a, b) => a.index - b.index)) {
    tabs.splice(
      Math.min(g.index, tabs.length),
      0,
      <div
        key={`ghost:${g.key}`}
        className={classes.tab}
        data-ghost
        data-active={g.active || undefined}
        aria-hidden
        style={{ '--lb-tab-w': `${g.width}px` } as CSSProperties}
        onAnimationEnd={() => drop(g.key)}
      >
        <span className={classes.tabTitle}>{g.title}</span>
      </div>,
    );
  }
  return (
    <div className={classes.tabs} role="tablist" aria-label="Open windows">
      {tabs}
    </div>
  );
}

export function DesktopShell({ live, run, onShortcuts }: { live: LiveStatus; run: RunCommand; onShortcuts(): void }) {
  const paletteHint = useComboHint('palette.open');
  const [view, setView] = useDesktopView();
  // Where each frame stands in the Multiple Windows view; kept while switching views, so switching back finds them as they were.
  const [frames] = useState(createFrameStore);
  // What each window has selected, for the preview pane.
  const [previews] = useState(createPreviewStore);
  const [preview, setPreview] = usePreviewPane();
  return (
    <FrameStoreContext.Provider value={frames}>
    <PreviewStoreContext.Provider value={previews}>
    <div className={classes.desktop}>
      <header className={classes.menubar}>
        <span className={classes.brand}>
          <img src="/icon.svg" alt="" />
          LibreBooks
        </span>
        <AlphaBadge />
        <TopMenu run={run} onShortcuts={onShortcuts} view={view} setView={setView} />
        <span className={classes.spacer} />
        <Tooltip label="Search and go to anything">
          <UnstyledButton className={classes.searchButton} onClick={palette.open}>
            <IconSearch size={14} />
            <span style={{ flex: 1 }}>Search…</span>
            {paletteHint && <Kbd size="xs">{paletteHint}</Kbd>}
          </UnstyledButton>
        </Tooltip>
        <FeedbackButton />
        <FixtureBadge />
        <LiveIndicator status={live} />
        <ThemeToggle />
        <UserMenu />
      </header>
      <div className={classes.body}>
        <NavRail />
        <main className={classes.main}>
          {view === 'one' && <WindowTabs />}
          <div className={classes.work}>
            <WindowHost layout={view === 'one' ? 'tabs' : 'floating'} />
            {view === 'one' && preview && <PreviewPane onHide={() => setPreview(false)} />}
          </div>
        </main>
      </div>
    </div>
    </PreviewStoreContext.Provider>
    </FrameStoreContext.Provider>
  );
}
