// What a window shows when it can't: its code didn't download (a server update
// replaced the files while this tab was open, or the connection dropped), or
// it hit a bug. Each window has its own boundary, so one broken window doesn't
// take the others (and their unsaved work) down with it.

import { Alert, Button, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { IconCloudOff, IconRefresh } from '@tabler/icons-react';
import { Component, Fragment, useEffect, useState, type ReactNode } from 'react';
import { announceUpdate, checkForUpdate, isCodeLoadError, markShown, retryCodeLoads, type UpdateCheck } from '~/windows/codeLoad';
import { useWindowsSelector } from '~/windows/WindowsProvider';
import classes from './windowError.module.css';

interface BoundaryProps {
  children: ReactNode;
  windowKey: string;
  onClose(): void;
}

export class WindowErrorBoundary extends Component<BoundaryProps, { error: Error | null; attempt: number }> {
  override state = { error: null as Error | null, attempt: 0 };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error) {
    if (!isCodeLoadError(error)) return;
    markShown(error);
    // Shown now: the next mount of this code (Try again, or the window closed
    // and opened again) gets a fresh download attempt.
    retryCodeLoads();
  }
  /** Draw the window again from scratch: a fresh attempt at its code. */
  private retry = () => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));
  override render() {
    const { error, attempt } = this.state;
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    if (isCodeLoadError(error)) return <CodeDidNotLoad windowKey={this.props.windowKey} onRetry={this.retry} onClose={this.props.onClose} />;
    return (
      <Stack p="md">
        <Alert color="red" title="This window hit a problem">
          <Text size="sm" mb="sm">
            {error.message}
          </Text>
          <Button size="xs" variant="light" color="red" onClick={this.props.onClose}>
            Close window
          </Button>
        </Alert>
      </Stack>
    );
  }
}

/** Unsaved changes in windows other than this one (a reload would lose them). */
function useOtherDirtyCount(windowKey: string): number {
  return useWindowsSelector((s) => Object.keys(s.dirty).filter((k) => k !== windowKey).length);
}

function CodeDidNotLoad({ windowKey, onRetry, onClose }: { windowKey: string; onRetry(): void; onClose(): void }) {
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const dirty = useOtherDirtyCount(windowKey);
  useEffect(() => {
    let live = true;
    void checkForUpdate().then((r) => {
      if (!live) return;
      if (r === 'updated') announceUpdate(); // this panel says it; the app-wide notice needn't
      setCheck(r);
    });
    return () => {
      live = false;
    };
  }, []);

  if (check === null) {
    return (
      <div className={classes.wrap} aria-busy="true">
        <Loader size="sm" type="dots" />
      </div>
    );
  }
  const updated = check === 'updated';
  const unsaved = dirty > 0 && (
    <Text className={classes.note}>
      {dirty === 1 ? 'Another window has' : `${dirty} other windows have`} unsaved changes: save {dirty === 1 ? 'it' : 'them'} first, or the browser will ask before
      reloading.
    </Text>
  );
  return (
    <div className={classes.wrap}>
      <section className={classes.panel} role="alert" aria-labelledby={`${windowKey}-problem`} data-testid="window-code-error" data-kind={updated ? 'updated' : 'network'}>
        <span className={classes.icon} aria-hidden>
          {updated ? <IconRefresh size={22} /> : <IconCloudOff size={22} />}
        </span>
        <Title order={3} className={classes.title} id={`${windowKey}-problem`}>
          {updated ? 'LibreBooks was updated' : "This window couldn't load"}
        </Title>
        <Text className={classes.body}>
          {updated
            ? 'A newer version is on the server, and this window needs its files. Reload to continue.'
            : check === 'unreachable'
              ? "Its files didn't download, and the server isn't answering. Check your connection, then try again."
              : "Its files didn't download. Try again; if it keeps happening, reload the page."}
        </Text>
        {unsaved}
        <Group gap="xs" className={classes.actions}>
          {updated ? (
            <Button leftSection={<IconRefresh size={16} />} onClick={() => location.reload()} autoFocus>
              Reload
            </Button>
          ) : (
            <>
              <Button onClick={onRetry} autoFocus>
                Try again
              </Button>
              <Button variant="default" onClick={() => location.reload()}>
                Reload page
              </Button>
            </>
          )}
          <Button variant="subtle" color="gray" onClick={onClose}>
            Close window
          </Button>
        </Group>
      </section>
    </div>
  );
}
