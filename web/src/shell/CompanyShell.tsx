// Everything under `/c/:companyId`: the company's context, its live-update
// stream, the window manager, global shortcuts, and the desktop or phone shell.

import { useDocumentTitle } from '@mantine/hooks';
import { memo, useCallback } from 'react';
import { Navigate, useParams } from 'react-router';
import { CompanyProvider, useCompanyEvents, useCompanyId } from '~/api/context';
import { useCompanyInfo } from '~/api/hooks';
import { QuickCreateProvider } from '~/inputs/QuickCreate';
import { useIsMobile } from '~/lib/useMobile';
import { useCompanyAccent } from '~/theme/accent';
import { windowTitle } from '~/windows/catalog';
import { WindowsProvider, useWindowsSelector } from '~/windows/WindowsProvider';
import { CommandPalette } from './CommandPalette';
import { FeedbackLayer } from '~/feedback/FeedbackMode';
import { DesktopShell } from './DesktopShell';
import { GlobalDialogs, useGlobalCommands } from './GlobalCommands';
import { MobileShell } from './MobileShell';

export function CompanyShell() {
  const { companyId } = useParams();
  if (!companyId) return <Navigate to="/" replace />;
  return (
    <CompanyProvider companyId={companyId}>
      <WindowsProvider base={`/c/${encodeURIComponent(companyId)}`}>
        <QuickCreateProvider>
          <ShellInner />
        </QuickCreateProvider>
      </WindowsProvider>
    </CompanyProvider>
  );
}

/**
 * Memoised: CompanyShell reads the route, so it redraws on every URL change
 * (each window opened or switched to); the shell below has no props and
 * subscribes to what it shows itself.
 */
const ShellInner = memo(function ShellInner() {
  const co = useCompanyId();
  const live = useCompanyEvents(co);
  const cmds = useGlobalCommands();
  const mobile = useIsMobile();
  const { setOverlay } = cmds;
  const onShortcuts = useCallback(() => setOverlay(true), [setOverlay]);
  return (
    <>
      <DocumentTitle />
      <CompanyAccent />
      {mobile ? <MobileShell live={live} onShortcuts={onShortcuts} /> : <DesktopShell live={live} run={cmds.run} onShortcuts={onShortcuts} />}
      <CommandPalette run={cmds.run} />
      <FeedbackLayer />
      <GlobalDialogs {...cmds} />
    </>
  );
});

/** The company's theme colour on the whole document while it's open. */
function CompanyAccent() {
  const { data: info } = useCompanyInfo();
  useCompanyAccent(info?.theme_color);
  return null;
}

/** The browser tab's title: the active window, then the company. Its own component, so the shell doesn't redraw with it. */
function DocumentTitle() {
  const { data: info } = useCompanyInfo();
  const title = useWindowsSelector((s) => {
    const active = s.windows.find((w) => w.key === s.active);
    return active ? windowTitle(active, s.titles) : null;
  });
  useDocumentTitle([title, info?.name, 'LibreBooks'].filter(Boolean).join(' · '));
  return null;
}
