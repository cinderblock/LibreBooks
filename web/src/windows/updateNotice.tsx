// Vite reports a chunk that wouldn't load with a `vite:preloadError` event on
// window (its default is to rethrow, which we keep: the import then fails into
// whatever asked for it). A window's own failure shows in that window. Others
// (the idle prefetch of windows' code, code a window loads on demand) are
// otherwise silent, so when one turns out to be a new version on the server,
// say so once, with a reload.

import { Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { announceUpdate, checkForUpdate, isShown, updateAnnounced } from './codeLoad';

const NOTICE_ID = 'lb-app-updated';
let installed = false;

export function installUpdateNotice(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('vite:preloadError', (event) => {
    const error = (event as Event & { payload?: unknown }).payload;
    // After the import's own handlers have run: a window that shows it marks it first.
    setTimeout(() => {
      if (updateAnnounced() || isShown(error)) return;
      void checkForUpdate().then((r) => {
        if (r !== 'updated' || updateAnnounced()) return;
        announceUpdate();
        notifications.show({
          id: NOTICE_ID,
          title: 'LibreBooks was updated',
          message: (
            <>
              <Text size="sm">Reload to get the new version. Save any unsaved work first.</Text>
              <Group mt="xs">
                <Button size="compact-sm" onClick={() => location.reload()}>
                  Reload
                </Button>
              </Group>
            </>
          ),
          autoClose: false,
          withCloseButton: true,
        });
      });
    }, 0);
  });
}
