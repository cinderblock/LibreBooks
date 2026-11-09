// Pieces every transaction form shares: the action bar (with each button's
// shortcut), the "someone else changed this" conflict dialog and banner, and the
// Transaction Journal (Ctrl+Y) and History (Ctrl+H) dialogs.

import { ActionIcon, Alert, Button, Group, Kbd, Loader, Modal, Stack, Table, Text, Tooltip, UnstyledButton, type ButtonProps } from '@mantine/core';
import { IconAlertTriangle, IconChevronLeft, IconChevronRight, IconRefresh } from '@tabler/icons-react';
import { useMediaQuery } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { useApi, useCompanyId } from '~/api/context';
import { describeError } from '~/api/errors';
import { useAccountIndex } from '~/api/hooks';
import { qk } from '~/api/keys';
import type { Txn } from '~/api/types';
import { formatDate } from '~/lib/dates';
import { formatMoney } from '~/lib/money';
import type { CommandId } from '~/keyboard/commands';
import { useComboHint } from '~/keyboard/KeyboardProvider';
import classes from './forms.module.css';
import { withStableHandlers } from '~/lib/stableHandlers';

/**
 * Blur the focused field so it commits what was typed (an amount field
 * evaluates its arithmetic on blur), then wait a tick for React to apply it.
 * Saving from a shortcut (Alt+S) while the caret is still in a field needs this.
 */
export async function flushActiveField(): Promise<HTMLElement | null> {
  const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  el?.blur();
  await new Promise((r) => setTimeout(r, 0));
  return el;
}

export function ShortcutButton({
  command,
  children,
  ...props
}: { command?: CommandId; children: ReactNode } & ButtonProps & Omit<ComponentPropsWithoutRef<'button'>, keyof ButtonProps>) {
  const hint = useComboHint(command ?? 'palette.open');
  // Keyboard hints mean nothing on a touch screen.
  const touch = useMediaQuery('(pointer: coarse)');
  const shown = command && !touch ? hint : '';
  const button = (
    <Button {...props} rightSection={shown && !props.rightSection ? <Kbd size="xs">{shown}</Kbd> : props.rightSection}>
      {children}
    </Button>
  );
  return shown ? (
    <Tooltip label={`${typeof children === 'string' ? children : ''} (${shown})`} openDelay={600}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}

/**
 * A form's footer: sticks to the bottom of its window. `start` holds the quiet
 * actions (Clear, Revert) at the left; the children (Save & New, Save & Close)
 * sit at the right, the last one the primary.
 */
export function FormActionBar({ children, start, mobile }: { children: ReactNode; start?: ReactNode; mobile?: boolean }) {
  return (
    <div className={mobile ? classes.mobileActions : classes.actions}>
      {!mobile && start && (
        <Group gap="xs" wrap="nowrap" className={classes.actionsStart}>
          {start}
        </Group>
      )}
      <Group justify="flex-end" gap="xs" wrap={mobile ? 'nowrap' : 'wrap'} className={classes.actionsEnd}>
        {children}
      </Group>
    </div>
  );
}

/**
 * The toolbar across the top of a form window (QuickBooks' ribbon, flattened):
 * Previous / Next, the form's name in large type, its state, then its tools.
 * It sticks to the top of the window as the form scrolls.
 */
export function FormToolbar({ title, status, onPrev, onNext, children }: { title: string; status?: ReactNode; onPrev?(): void; onNext?(): void; children?: ReactNode }) {
  const prev = useComboHint('txn.prev');
  const next = useComboHint('txn.next');
  return (
    <div className={classes.toolbar} role="toolbar" aria-label={`${title} toolbar`}>
      {(onPrev || onNext) && (
        <div className={classes.pager}>
          <Tooltip label={`Previous${prev ? ` (${prev})` : ''}`} openDelay={400}>
            <ActionIcon variant="subtle" color="gray" size="md" onClick={onPrev} disabled={!onPrev} aria-label="Previous">
              <IconChevronLeft size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={`Next${next ? ` (${next})` : ''}`} openDelay={400}>
            <ActionIcon variant="subtle" color="gray" size="md" onClick={onNext} disabled={!onNext} aria-label="Next">
              <IconChevronRight size={18} />
            </ActionIcon>
          </Tooltip>
        </div>
      )}
      <h2 className={classes.formTitle}>{title}</h2>
      <Group gap={6} wrap="nowrap">
        {status}
      </Group>
      <span className={classes.toolbarSpacer} />
      <div className={classes.tools}>{children}</div>
    </div>
  );
}

/** One tool in a form's toolbar: an icon over a short label; its key in the tooltip. */
export function ToolButton({
  icon,
  label,
  command,
  onClick,
  disabled,
  danger,
  ariaLabel,
  tip,
  active,
  badge,
}: {
  icon: ReactNode;
  label: string;
  command?: CommandId;
  onClick?(): void;
  disabled?: boolean;
  danger?: boolean;
  /** The accessible name when it should say more than the label ("Memorize report"). */
  ariaLabel?: string;
  /** The tooltip, when it should say more than the label. */
  tip?: string;
  /** Pressed in (a toggle that's on, a filter that's set). */
  active?: boolean;
  /** A small count over the icon (filters set). */
  badge?: ReactNode;
}) {
  const hint = useComboHint(command ?? 'palette.open');
  const shown = command ? hint : '';
  const text = tip ?? label;
  return (
    <Tooltip label={shown ? `${text} (${shown})` : text} openDelay={500}>
      <UnstyledButton
        className={classes.tool}
        onClick={onClick}
        disabled={disabled}
        data-disabled={disabled || undefined}
        data-danger={danger || undefined}
        data-active={active || undefined}
        aria-label={ariaLabel ?? label}
        aria-pressed={active === undefined ? undefined : active}
      >
        <span className={classes.toolIcon}>
          {icon}
          {badge && <span className={classes.toolBadge}>{badge}</span>}
        </span>
        <span className={classes.toolLabel}>{label}</span>
      </UnstyledButton>
    </Tooltip>
  );
}

/**
 * A toolbar tool that opens a menu or popover: no tooltip of its own (one
 * between a Menu.Target and its button would take the menu's aria-expanded
 * off the button, and Esc would then close the window), and a small chevron.
 */
export const ToolMenuButton = forwardRef<
  HTMLButtonElement,
  { icon: ReactNode; label: string; ariaLabel?: string; disabled?: boolean; loading?: boolean; active?: boolean; badge?: ReactNode } & Omit<ComponentPropsWithoutRef<'button'>, 'children'>
>(function ToolMenuButton({ icon, label, ariaLabel, disabled, loading, active, badge, className, ...rest }, ref) {
  // Menu.Target and Popover.Target clone this with their own props (a className among them): merge, don't drop ours.
  return (
    <UnstyledButton
      {...rest}
      ref={ref}
      className={className ? `${classes.tool} ${className}` : classes.tool}
      disabled={disabled || loading}
      data-disabled={disabled || undefined}
      data-active={active || undefined}
      aria-label={ariaLabel ?? label}
    >
      <span className={classes.toolIcon}>
        {loading ? <Loader size={14} /> : icon}
        {badge && <span className={classes.toolBadge}>{badge}</span>}
      </span>
      <span className={classes.toolLabel}>
        {label} <span className={classes.toolChevron}>▾</span>
      </span>
    </UnstyledButton>
  );
});

export function ToolDivider() {
  return <span className={classes.toolDivider} aria-hidden />;
}

export const ConflictModal = withStableHandlers(function ConflictModal({
  opened,
  what,
  onReload,
  onOverwrite,
  onCancel,
}: {
  opened: boolean;
  what: string;
  onReload(): void;
  onOverwrite(): void;
  onCancel(): void;
}) {
  return (
    <Modal opened={opened} onClose={onCancel} title="Someone else changed this" centered>
      <Stack>
        <Text>
          Another user (or another window) saved this {what} after you opened it. Saving now would overwrite their changes.
        </Text>
        <Text size="sm" c="dimmed">
          Reload to see their version (your edits here are discarded), or keep your version and replace theirs.
        </Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Keep editing
          </Button>
          <Button color="orange" variant="light" onClick={onOverwrite}>
            Save mine anyway
          </Button>
          <Button leftSection={<IconRefresh size={16} />} onClick={onReload} data-autofocus>
            Reload theirs
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
});

export function RemoteChangeBanner({ onReload, what = 'transaction' }: { onReload(): void; what?: string }) {
  return (
    <Alert color="orange" icon={<IconAlertTriangle size={18} />} p="xs">
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm">Someone else just saved a change to this {what}.</Text>
        <Button size="xs" variant="light" color="orange" onClick={onReload}>
          Reload
        </Button>
      </Group>
    </Alert>
  );
}

/** QBD's Transaction Journal (Ctrl+Y): the debits and credits this form makes. */
export const PostingsModal = withStableHandlers(function PostingsModal({ txn, onClose }: { txn: Txn | null; onClose(): void }) {
  const api = useApi();
  const co = useCompanyId();
  const accounts = useAccountIndex();
  const preview = useQuery({
    queryKey: ['preview', txn],
    queryFn: () => api.previewTxn(co, txn!),
    enabled: !!txn,
    retry: false,
  });
  const rows = preview.data?.postings ?? [];
  return (
    <Modal opened={!!txn} onClose={onClose} title="Transaction Journal" size="lg" centered>
      {preview.isLoading && <Loader size="sm" />}
      {preview.error && <Alert color="red">{describeError(preview.error)}</Alert>}
      {preview.data && (
        <Table striped withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Account</Table.Th>
              <Table.Th>Memo</Table.Th>
              <Table.Th ta="right">Debit</Table.Th>
              <Table.Th ta="right">Credit</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((p, i) => (
              <Table.Tr key={i}>
                <Table.Td>{accounts.get(p.account_id)?.full_name ?? p.account_id}</Table.Td>
                <Table.Td>{p.memo}</Table.Td>
                <Table.Td ta="right">{p.amount > 0 ? formatMoney(p.amount) : ''}</Table.Td>
                <Table.Td ta="right">{p.amount < 0 ? formatMoney(-p.amount) : ''}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th colSpan={2}>Total</Table.Th>
              <Table.Th ta="right">{formatMoney(rows.reduce((s, p) => s + Math.max(0, p.amount), 0))}</Table.Th>
              <Table.Th ta="right">{formatMoney(rows.reduce((s, p) => s + Math.max(0, -p.amount), 0))}</Table.Th>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      )}
    </Modal>
  );
});

/** Ctrl+H: who changed this transaction, and when. */
export const HistoryModal = withStableHandlers(function HistoryModal({ txnId, onClose }: { txnId: string | null; onClose(): void }) {
  const api = useApi();
  const co = useCompanyId();
  const history = useQuery({ queryKey: qk.history(co, txnId ?? ''), queryFn: () => api.history(co, txnId!), enabled: !!txnId });
  return (
    <Modal opened={!!txnId} onClose={onClose} title="Transaction History" size="lg" centered>
      {history.isLoading && <Loader size="sm" />}
      {history.error && <Alert color="red">{describeError(history.error)}</Alert>}
      {history.data && history.data.length === 0 && <Text c="dimmed">No recorded changes yet.</Text>}
      {history.data && history.data.length > 0 && (
        <Table>
          <Table.Tbody>
            {history.data.map((h) => (
              <Table.Tr key={h.id}>
                <Table.Td>{formatDate(h.at.slice(0, 10))}</Table.Td>
                <Table.Td>{h.at.slice(11, 19)}</Table.Td>
                <Table.Td>{h.user ?? '—'}</Table.Td>
                <Table.Td>{h.action}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Modal>
  );
});

/** "credit card charge" → "Credit Card Charge": a form's noun as its toolbar title. */
export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}
