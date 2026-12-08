// Phone layout: a header with back and search, the active window full screen,
// and a bottom tab bar with a big "+" for creating things. Windows form a stack:
// back closes the current one and returns to the one before (asking first if it
// has unsaved changes).
//
// The header, the tab bar and the "More" sheet's window list each subscribe to
// just the part of the window list they show, so the rest of the shell (both
// sheets, their grids of buttons) doesn't redraw as windows open and change.

import { ActionIcon, Drawer, Group, Stack, Text, UnstyledButton, Button } from '@mantine/core';
import {
  IconArrowLeft,
  IconBuildingBank,
  IconBuildingStore,
  IconCash,
  IconChecks,
  IconCreditCard,
  IconDots,
  IconFileInvoice,
  IconHome,
  IconPlus,
  IconReceipt,
  IconSearch,
  IconTruck,
  IconUserCircle,
  IconUserPlus,
  IconUsers,
} from '@tabler/icons-react';
import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { LiveStatus } from '~/api/context';
import { useQuickCreate } from '~/inputs/QuickCreate';
import { windowTitle } from '~/windows/catalog';
import { useWindowActions, useWindowsSelector } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { FixtureBadge, LiveIndicator, NAV_ICONS, ThemeToggle } from './chrome';
import { NAV_ITEMS } from './menus';
import { palette } from './palette';
import { useSignOut } from './UserMenu';
import { WindowHost } from './WindowHost';
import classes from './shell.module.css';
import { AlphaBadge } from '~/alpha/AlphaNotice';
import { FeedbackButton } from '~/feedback/FeedbackMode';

function SheetItem({ icon, label, onClick, todo, index = 0 }: { icon: ReactNode; label: string; onClick(): void; todo?: boolean; index?: number }) {
  return (
    <UnstyledButton className={classes.sheetItem} onClick={onClick} data-todo={todo || undefined} style={{ '--i': index } as CSSProperties}>
      {icon}
      {label}
    </UnstyledButton>
  );
}

/** The active window's kind, for the tab bar's highlight. */
function useActiveKind() {
  return useWindowsSelector((s) => s.windows.find((w) => w.key === s.active)?.kind);
}

function MobileHeader({ live }: { live: LiveStatus }) {
  const { back } = useWindowActions();
  const active = useWindowsSelector((s) => {
    const w = s.windows.find((x) => x.key === s.active);
    return { key: w?.key, kind: w?.kind, title: w ? windowTitle(w, s.titles) : 'LibreBooks', many: s.windows.length > 1 };
  });
  return (
    <header className={classes.mheader}>
      {active.key && active.kind !== 'home' ? (
        <ActionIcon variant="subtle" size="xl" aria-label="Back" onClick={() => back(active.key!)}>
          <IconArrowLeft size={22} />
        </ActionIcon>
      ) : (
        <span style={{ width: 8 }} />
      )}
      {/* Keyed by window, so a new title slides in rather than swapping in place. */}
      <span key={active.key ?? 'none'} className={classes.mtitle} data-changed={active.many || undefined}>
        {active.title}
      </span>
      <AlphaBadge size="xs" />
      <FixtureBadge size="xs" />
      <LiveIndicator status={live} />
      <FeedbackButton compact />
      <ActionIcon variant="subtle" size="xl" aria-label="Search" onClick={palette.open}>
        <IconSearch size={22} />
      </ActionIcon>
    </header>
  );
}

function TabBar({ go, onPlus, onMore, plus }: { go(path: string): void; onPlus(): void; onMore(): void; plus: boolean }) {
  const kind = useActiveKind();
  const tab = (kinds: readonly string[]) => (kind && kinds.includes(kind)) || undefined;
  return (
    <nav className={classes.tabbar} aria-label="Main">
      <UnstyledButton className={classes.tabbarItem} data-active={tab(['home'])} onClick={() => go(paths.home())}>
        <span className={classes.tabbarIcon}>
          <IconHome size={22} stroke={1.6} />
        </span>
        Home
      </UnstyledButton>
      <UnstyledButton className={classes.tabbarItem} data-active={tab(['customers'])} onClick={() => go(paths.customers())}>
        <span className={classes.tabbarIcon}>
          <IconUsers size={22} stroke={1.6} />
        </span>
        Customers
      </UnstyledButton>
      <ActionIcon className={classes.plus} size={54} radius="xl" aria-label="Create" data-open={plus || undefined} onClick={onPlus}>
        <IconPlus size={28} />
      </ActionIcon>
      <UnstyledButton className={classes.tabbarItem} data-active={tab(['banking', 'register', 'check'])} onClick={() => go(paths.banking())}>
        <span className={classes.tabbarIcon}>
          <IconBuildingBank size={22} stroke={1.6} />
        </span>
        Banking
      </UnstyledButton>
      <UnstyledButton className={classes.tabbarItem} data-active={tab(['vendors', 'employees', 'reports', 'report', 'accounts', 'list', 'company', 'find'])} onClick={onMore}>
        <span className={classes.tabbarIcon}>
          <IconDots size={22} stroke={1.6} />
        </span>
        More
      </UnstyledButton>
    </nav>
  );
}

/** The "More" sheet's list of open windows (rendered only while the sheet is open). */
function OpenWindowList({ onPick }: { onPick(): void }) {
  const { activate } = useWindowActions();
  const state = useWindowsSelector((s) => ({ windows: s.windows, titles: s.titles, dirty: s.dirty, active: s.active }));
  if (state.windows.length <= 1) return null;
  return (
    <div>
      <Text size="sm" fw={600} mb={4}>
        Open windows
      </Text>
      <Stack gap={2}>
        {state.windows.map((w) => (
          <Button
            key={w.key}
            variant={w.key === state.active ? 'light' : 'subtle'}
            justify="space-between"
            onClick={() => {
              onPick();
              activate(w.key);
            }}
            rightSection={state.dirty[w.key] ? <span className={classes.dirtyDot} /> : null}
          >
            {windowTitle(w, state.titles)}
          </Button>
        ))}
      </Stack>
    </div>
  );
}

export function MobileShell({ live, onShortcuts }: { live: LiveStatus; onShortcuts(): void }) {
  const { open } = useWindowActions();
  const qc = useQuickCreate();
  const [plus, setPlus] = useState(false);
  const [more, setMore] = useState(false);
  const signOut = useSignOut();
  const navigate = useNavigate();
  const go = useCallback(
    (p: string) => {
      setPlus(false);
      setMore(false);
      open(p);
    },
    [open],
  );

  return (
    <div className={classes.mobile}>
      <MobileHeader live={live} />
      <main className={classes.mmain}>
        <WindowHost />
      </main>
      <TabBar go={go} plus={plus} onPlus={() => setPlus(true)} onMore={() => setMore(true)} />

      <Drawer opened={plus} onClose={() => setPlus(false)} position="bottom" size="auto" title="Create" radius="md">
        <div className={classes.sheetGrid}>
          <SheetItem index={0} icon={<IconChecks size={26} />} label="Write Check" onClick={() => go(paths.newCheck())} />
          <SheetItem index={1} icon={<IconFileInvoice size={26} />} label="Invoice" onClick={() => go(paths.form('invoice'))} />
          <SheetItem index={2} icon={<IconCash size={26} />} label="Receive Payment" onClick={() => go(paths.form('receive-payment'))} />
          <SheetItem index={3} icon={<IconReceipt size={26} />} label="Enter Bill" onClick={() => go(paths.form('bill'))} />
          <SheetItem index={4} icon={<IconBuildingBank size={26} />} label="Deposit" onClick={() => go(paths.form('deposit'))} />
          <SheetItem index={5} icon={<IconCreditCard size={26} />} label="Card Charge" onClick={() => go(paths.form('cc-charge'))} />
          <SheetItem
            index={6}
            icon={<IconUserPlus size={26} />}
            label="New Customer"
            onClick={() => {
              setPlus(false);
              void qc.createEntity('', ['Customer']);
            }}
          />
          <SheetItem
            index={7}
            icon={<IconTruck size={26} />}
            label="New Vendor"
            onClick={() => {
              setPlus(false);
              void qc.createEntity('', ['Vendor']);
            }}
          />
          <SheetItem
            index={8}
            icon={<IconPlus size={26} />}
            label="New Account"
            onClick={() => {
              setPlus(false);
              void qc.createAccount('');
            }}
          />
        </div>
      </Drawer>

      <Drawer opened={more} onClose={() => setMore(false)} position="bottom" size="auto" title="More" radius="md">
        <Stack gap="md">
          <div className={classes.sheetGrid}>
            {NAV_ITEMS.filter((n) => !['Home', 'Customers', 'Banking'].includes(n.label)).map((n, i) => (
              <SheetItem key={n.label} index={i} icon={NAV_ICONS[n.icon]!(26)} label={n.label === 'Lists' ? 'Accounts' : n.label} onClick={() => go(n.path)} />
            ))}
            <SheetItem index={5} icon={<IconSearch size={26} />} label="Find" onClick={() => go(paths.find())} />
            <SheetItem index={6} icon={<IconUserCircle size={26} />} label="My Account" onClick={() => go(paths.account())} />
            <SheetItem
              index={7}
              icon={<IconBuildingStore size={26} />}
              label="Companies"
              onClick={() => {
                setMore(false);
                void navigate('/companies');
              }}
            />
          </div>
          <OpenWindowList onPick={() => setMore(false)} />
          <Group justify="space-between">
            <Button
              variant="subtle"
              onClick={() => {
                setMore(false);
                onShortcuts();
              }}
            >
              Keyboard shortcuts
            </Button>
            <Group gap="xs">
              {signOut && (
                <Button variant="subtle" color="gray" onClick={signOut}>
                  Sign out
                </Button>
              )}
              <ThemeToggle />
            </Group>
          </Group>
        </Stack>
      </Drawer>
    </div>
  );
}
