// Small pieces of chrome shared by both shells.

import { ActionIcon, Badge, Tooltip, useComputedColorScheme, useMantineColorScheme } from '@mantine/core';
import {
  IconBuilding,
  IconBuildingBank,
  IconHome,
  IconId,
  IconListDetails,
  IconMoon,
  IconReportAnalytics,
  IconSun,
  IconTruck,
  IconUsers,
} from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import type { ReactNode } from 'react';
import { useApi, type LiveStatus } from '~/api/context';
import classes from './shell.module.css';

export const NAV_ICONS: Record<string, (size: number) => ReactNode> = {
  home: (s) => <IconHome size={s} stroke={1.6} />,
  customers: (s) => <IconUsers size={s} stroke={1.6} />,
  vendors: (s) => <IconTruck size={s} stroke={1.6} />,
  employees: (s) => <IconId size={s} stroke={1.6} />,
  banking: (s) => <IconBuildingBank size={s} stroke={1.6} />,
  reports: (s) => <IconReportAnalytics size={s} stroke={1.6} />,
  lists: (s) => <IconListDetails size={s} stroke={1.6} />,
  company: (s) => <IconBuilding size={s} stroke={1.6} />,
};

/**
 * Tooltips are for pointers that hover. A phone fakes a hover where it was last
 * tapped, which would leave a tooltip standing over whatever slid in there.
 */
function useHoverless(): boolean {
  return useMediaQuery('(hover: none)') ?? false;
}

export function ThemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('light');
  const dark = computed === 'dark';
  const hoverless = useHoverless();
  return (
    <Tooltip label={dark ? 'Light mode' : 'Dark mode'} disabled={hoverless}>
      <ActionIcon variant="subtle" color="gray" onClick={() => setColorScheme(dark ? 'light' : 'dark')} aria-label="Toggle dark mode">
        {/* Keyed, so the new icon turns in rather than swapping in place. */}
        <span key={dark ? 'sun' : 'moon'} className="lb-swap-in">
          {dark ? <IconSun size={18} /> : <IconMoon size={18} />}
        </span>
      </ActionIcon>
    </Tooltip>
  );
}

const LIVE_LABEL: Record<LiveStatus, string> = {
  open: 'Live: changes by others appear as they happen',
  connecting: 'Connecting to live updates…',
  error: 'Live updates disconnected; retrying',
};

export function LiveIndicator({ status }: { status: LiveStatus }) {
  const hoverless = useHoverless();
  return (
    <Tooltip label={LIVE_LABEL[status]} disabled={hoverless}>
      <span className={classes.live} data-status={status} role="status" aria-label={LIVE_LABEL[status]} />
    </Tooltip>
  );
}

export function FixtureBadge({ size = 'sm' }: { size?: 'xs' | 'sm' }) {
  const api = useApi();
  const hoverless = useHoverless();
  if (api.mode !== 'fixtures') return null;
  return (
    <Tooltip label="Synthetic demo books held in memory; a reload starts over." disabled={hoverless}>
      <Badge variant="light" color="orange" size={size} style={{ flexShrink: 0 }}>
        Fixtures
      </Badge>
    </Tooltip>
  );
}
