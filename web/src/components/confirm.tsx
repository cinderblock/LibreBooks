// A yes/no question in the app's own dialog, in place of the browser's
// `window.confirm` (unstyled, and it blocks the page). Ask with `confirmAction`
// from anywhere; `<ConfirmHost />` (mounted once, in App) shows it. Like every
// dialog it grows from the button that asked and shrinks back there.

import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: string;
  message: ReactNode;
  /** The button that goes ahead ("Delete", "Void"). */
  confirmLabel: string;
  /** Red for something that destroys; the primary colour otherwise. */
  danger?: boolean;
}

interface Request extends ConfirmOptions {
  resolve(ok: boolean): void;
}

let show: ((r: Request) => void) | null = null;

/** Ask; resolves true to go ahead. Without a host (a test, a broken page) it falls back to the browser's. */
export function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) {
      resolve(window.confirm(typeof opts.message === 'string' ? `${opts.title}\n\n${opts.message}` : opts.title));
      return;
    }
    show({ ...opts, resolve });
  });
}

export function ConfirmHost() {
  // The request stays while the dialog animates closed, so its words don't vanish mid-way.
  const [req, setReq] = useState<Request | null>(null);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    show = (r) => {
      setReq((prev) => {
        prev?.resolve(false); // A second question while one is open: the first is a no.
        return r;
      });
      setOpened(true);
    };
    return () => {
      show = null;
    };
  }, []);
  const answer = (ok: boolean) => {
    if (!opened) return;
    setOpened(false);
    req?.resolve(ok);
  };
  return (
    <Modal opened={opened} onClose={() => answer(false)} title={req?.title} size="sm" data-testid="confirm-dialog">
      <Stack gap="lg">
        {typeof req?.message === 'string' ? (
          <Text size="sm" c="dimmed">
            {req.message}
          </Text>
        ) : (
          req?.message
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={() => answer(false)}>
            Cancel
          </Button>
          <Button color={req?.danger ? 'red' : undefined} onClick={() => answer(true)} data-autofocus>
            {req?.confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
