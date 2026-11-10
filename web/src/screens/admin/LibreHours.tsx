// LibreHours (Company → Administration → LibreHours; admin): setting up and
// watching the hours exchange (plans/librehours-integration.md). LibreHours is
// the separate time-tracking product; the exchange brings people's hours into
// these books as time records and sends LibreHours the lists to book against.
//
// Either side can start the conversation, and the admin picks:
// - **Push**: LibreHours sends here. It needs an integration token minted
//   below (shown once) and a way to reach this server.
// - **Pull**: these books ask LibreHours every minute. They need LibreHours'
//   address and the key LibreHours minted (write-only here), and nothing
//   inbound.
// - **Both**: push for speed, pull to catch up.
//
// Routes: `GET`/`PUT /hours-exchange`, `PUT …/key`, `GET …/status`,
// `POST …/fetch-now`, `GET`/`POST /integration-tokens`, `DELETE …/:id`.

import { ActionIcon, Alert, Badge, Button, Card, Code, CopyButton, Group, Modal, PasswordInput, SegmentedControl, Select, Stack, Switch, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconCopy, IconKey, IconPlugConnected, IconRefresh, IconTrash } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi, useCompanyId } from '~/api/context';
import { describeError, isApiError } from '~/api/errors';
import { useHoursExchange, useHoursStatus, useIntegrationTokens } from '~/api/hooks';
import { qk } from '~/api/keys';
import type { HoursExchangeSettings, HoursMode, HoursPullReport, IntegrationTokenInfo, MintedIntegrationToken } from '~/api/types';
import { confirmAction } from '~/components/confirm';
import { describePullReport } from '~/lib/librehours';
import { useIsMobile } from '~/lib/useMobile';
import { useWindow } from '~/windows/WindowsProvider';
import classes from '../screens.module.css';
import { AdminGate, When } from './common';

const MODE_HELP: Record<HoursMode, string> = {
  push: 'LibreHours sends time here as soon as someone submits it. LibreHours has to be able to reach this server: on the same network, over a tailnet, or through the Cloudflare tunnel.',
  pull: 'These books ask LibreHours for new time every minute. Nothing has to reach this server from outside: it only calls out.',
  both: 'LibreHours sends time straight away, and these books also ask every minute to catch anything missed. LibreHours has to be able to reach this server, as for push.',
};

const pushes = (m: HoursMode) => m === 'push' || m === 'both';
const pulls = (m: HoursMode) => m === 'pull' || m === 'both';

/** A 409 here is "five tokens already", not a stale edit: say what the server said. */
function tokenError(e: unknown): string {
  return isApiError(e) && e.status === 409 ? e.message : describeError(e);
}

export function LibreHoursWindow() {
  const win = useWindow();
  useEffect(() => win.setTitle('LibreHours'), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AdminGate what="The LibreHours exchange">
      <LibreHours />
    </AdminGate>
  );
}

function LibreHours() {
  const settings = useHoursExchange();
  const mobile = useIsMobile();
  if (settings.error) {
    return (
      <Stack p={mobile ? 'sm' : 'md'} className={classes.page}>
        <Alert color="red">{describeError(settings.error)}</Alert>
      </Stack>
    );
  }
  if (!settings.data) return null;
  return <Exchange saved={settings.data} />;
}

function Exchange({ saved }: { saved: HoursExchangeSettings }) {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const win = useWindow();
  const mobile = useIsMobile();
  const [draft, setDraft] = useState<HoursExchangeSettings>(saved);
  useEffect(() => setDraft(saved), [saved]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => win.setDirty(dirty), [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const applySaved = (s: HoursExchangeSettings) => {
    qc.setQueryData(qk.hoursExchange(co), s);
    void qc.invalidateQueries({ queryKey: qk.hoursStatus(co) });
  };
  const save = useMutation({
    mutationFn: (s: HoursExchangeSettings) => api.putHoursExchange(co, { ...s, hours_url: s.hours_url?.trim() || null }),
    onSuccess: (s) => {
      applySaved(s);
      notifications.show({ message: 'LibreHours settings saved.', color: 'teal' });
    },
  });
  const unpair = async () => {
    const ok = await confirmAction({
      title: 'Forget the paired LibreHours?',
      message: "The next LibreHours to call, or to be called, is paired in its place. Do this when you've moved to a new LibreHours; time already in the books stays.",
      confirmLabel: 'Forget it',
      danger: true,
    });
    if (ok) save.mutate({ ...saved, hours_instance: null });
  };
  const set = (patch: Partial<HoursExchangeSettings>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <Stack p={mobile ? 'sm' : 'md'} gap="md" className={classes.page} maw={900} data-testid="librehours">
      <Group justify="space-between" align="flex-start" wrap={mobile ? 'wrap' : 'nowrap'}>
        <div>
          <Title order={3}>LibreHours</Title>
          <Text size="sm" c="dimmed">
            LibreHours tracks people's time. The exchange brings their hours into these books as time records, and sends LibreHours the people, jobs and items to book them against.
          </Text>
        </div>
        <Switch label="Exchange on" checked={draft.enabled} onChange={(e) => set({ enabled: e.currentTarget.checked })} styles={{ root: { flexShrink: 0 }, body: { alignItems: 'center' } }} />
      </Group>
      {!draft.enabled && (
        <Alert color="gray" variant="light">
          The exchange is off: nothing moves either way, whatever is set below.
        </Alert>
      )}

      <Card withBorder>
        <Stack gap="sm">
          <Text fw={600}>Who starts the conversation</Text>
          <SegmentedControl
            fullWidth={mobile}
            maw={mobile ? undefined : 420}
            data={[
              { value: 'push', label: 'Push' },
              { value: 'pull', label: 'Pull' },
              { value: 'both', label: 'Both' },
            ]}
            value={draft.mode}
            onChange={(v) => set({ mode: v as HoursMode })}
            aria-label="Who starts the conversation"
          />
          <Text size="sm" c="dimmed" data-testid="mode-help">
            {MODE_HELP[draft.mode]}
          </Text>
          <Switch
            label="Let LibreHours create customer jobs"
            description="When someone books time to a job that isn't in these books yet. Off: the request waits for someone here to add the job."
            checked={draft.allow_job_create}
            onChange={(e) => set({ allow_job_create: e.currentTarget.checked })}
          />
          <Pairing instance={saved.hours_instance} onForget={() => void unpair()} busy={save.isPending} dirty={dirty} />
        </Stack>
      </Card>

      {pulls(draft.mode) && (
        <Section title="Pull: these books ask LibreHours" testid="pull-section">
          <TextInput
            label="LibreHours' address"
            description="Where these books reach LibreHours. Plain http only works for addresses on this network."
            placeholder="https://time.example.com"
            value={draft.hours_url ?? ''}
            onChange={(e) => set({ hours_url: e.currentTarget.value || null })}
          />
          <PullKey saved={saved} onSaved={applySaved} />
        </Section>
      )}

      {save.error && <Alert color="red">{describeError(save.error)}</Alert>}
      <Group justify="flex-end" gap="xs">
        {dirty && (
          <Button variant="default" onClick={() => setDraft(saved)} disabled={save.isPending}>
            Undo changes
          </Button>
        )}
        <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(draft)}>
          Save
        </Button>
      </Group>

      {pulls(draft.mode) && <PullStatus saved={saved} dirty={dirty} />}
      {pushes(draft.mode) && <PushTokens />}
    </Stack>
  );
}

function Section({ title, testid, children }: { title: string; testid: string; children: ReactNode }) {
  return (
    <Card withBorder data-testid={testid}>
      <Stack gap="sm">
        <Text fw={600}>{title}</Text>
        {children}
      </Stack>
    </Card>
  );
}

function Pairing({ instance, onForget, busy, dirty }: { instance: string | null; onForget(): void; busy: boolean; dirty: boolean }) {
  if (!instance) {
    return (
      <Text size="sm" c="dimmed" data-testid="pairing">
        Not paired yet. The first LibreHours to call, or to be called, is paired with this company, and from then on only that one is accepted.
      </Text>
    );
  }
  return (
    <Group gap="xs" justify="space-between" wrap="wrap" data-testid="pairing">
      <Text size="sm" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        Paired with LibreHours <Code>{instance}</Code>
      </Text>
      <Tooltip label="Save or undo your changes first" disabled={!dirty}>
        <Button size="compact-sm" variant="subtle" color="red" onClick={onForget} loading={busy} disabled={dirty}>
          Forget…
        </Button>
      </Tooltip>
    </Group>
  );
}

/** LibreHours' exchange key: write-only. Saved straight away, apart from the other settings, since it goes to the server's secrets. */
function PullKey({ saved, onSaved }: { saved: HoursExchangeSettings; onSaved(s: HoursExchangeSettings): void }) {
  const api = useApi();
  const co = useCompanyId();
  const [key, setKey] = useState('');
  const put = useMutation({
    mutationFn: () => api.putHoursKey(co, key),
    onSuccess: (s) => {
      setKey('');
      onSaved(s);
      notifications.show({ message: "LibreHours' key saved.", color: 'teal' });
    },
  });
  const has = !!saved.key_ref;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) put.mutate();
      }}
    >
      <Stack gap={6}>
        <Group align="flex-end" gap="xs" wrap="nowrap">
          <PasswordInput
            style={{ flex: 1, minWidth: 0 }}
            label={
              <Group gap={6} component="span" wrap="nowrap">
                LibreHours' exchange key
                <Badge size="xs" variant="light" color={has ? 'teal' : 'gray'} data-testid="key-state">
                  {has ? 'Saved' : 'Not set'}
                </Badge>
              </Group>
            }
            description={has ? 'Saved, and never shown again. Paste a new one to replace it.' : "Mint one on LibreHours' Accounting page and paste it here. It's kept with the server's secrets."}
            placeholder={has ? '••••••••••••' : 'Paste the key'}
            value={key}
            onChange={(e) => setKey(e.currentTarget.value)}
            autoComplete="off"
          />
          <Button type="submit" variant="default" leftSection={<IconKey size={16} />} loading={put.isPending} disabled={!key.trim()}>
            {has ? 'Replace' : 'Save key'}
          </Button>
        </Group>
        {put.error && <Alert color="red">{describeError(put.error)}</Alert>}
      </Stack>
    </form>
  );
}

function ReportText({ report }: { report: HoursPullReport }) {
  return (
    <Text size="sm" data-testid="pull-report">
      {describePullReport(report)}
    </Text>
  );
}

function PullStatus({ saved, dirty }: { saved: HoursExchangeSettings; dirty: boolean }) {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const status = useHoursStatus(true, true);
  const [result, setResult] = useState<HoursPullReport | null>(null);
  const fetchNow = useMutation({
    mutationFn: () => api.hoursFetchNow(co),
    onMutate: () => setResult(null),
    onSuccess: (r) => setResult(r),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.hoursStatus(co) });
      // Pairing happens on the first conversation.
      void qc.invalidateQueries({ queryKey: qk.hoursExchange(co) });
    },
  });
  const st = status.data;
  const why = dirty ? 'Save first: this uses the saved settings' : !saved.enabled ? 'The exchange is off' : !pulls(saved.mode) ? 'Save with Pull or Both first' : null;
  return (
    <Section title="Last pull" testid="pull-status">
      <Group justify="space-between" align="flex-start" gap="sm">
        <Stack gap={2}>
          <Text size="sm">
            <Text span c="dimmed">
              Last asked:{' '}
            </Text>
            <When iso={st?.last_attempt_at} fallback="not since the server started" />
          </Text>
          <Text size="sm">
            <Text span c="dimmed">
              Last worked:{' '}
            </Text>
            <When iso={st?.last_ok_at} fallback="not yet" />
          </Text>
        </Stack>
        <Tooltip label={why ?? 'Ask LibreHours now instead of waiting for the next minute'} openDelay={300}>
          <Button variant="default" leftSection={<IconRefresh size={16} />} loading={fetchNow.isPending} disabled={!!why} onClick={() => fetchNow.mutate()}>
            Fetch now
          </Button>
        </Tooltip>
      </Group>
      {fetchNow.error ? (
        <Alert color="red" title="LibreHours didn't answer" data-testid="fetch-error">
          {describeError(fetchNow.error)}
        </Alert>
      ) : result ? (
        <Alert color="teal" variant="light" title="Fetched" data-testid="fetch-result">
          <ReportText report={result} />
        </Alert>
      ) : st?.last_error ? (
        <Alert color="red" variant="light" title="The last try failed">
          {st.last_error}
        </Alert>
      ) : st?.last_report ? (
        <ReportText report={st.last_report} />
      ) : null}
    </Section>
  );
}

const EXPIRY = [
  { value: '', label: 'Never' },
  { value: '30', label: 'In 30 days' },
  { value: '90', label: 'In 90 days' },
  { value: '365', label: 'In a year' },
];

function PushTokens() {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const mobile = useIsMobile();
  const tokens = useIntegrationTokens();
  const [minting, setMinting] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeIntegrationToken(co, id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.integrationTokens(co) });
      notifications.show({ message: 'Token revoked.', color: 'teal' });
    },
    onError: (e) => notifications.show({ message: describeError(e), color: 'red' }),
  });
  const askRevoke = async (t: IntegrationTokenInfo) => {
    const ok = await confirmAction({
      title: `Revoke "${t.name}"?`,
      message: 'A LibreHours using it is refused from then on. Mint a new one first if you are swapping tokens.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (ok) revoke.mutate(t.id);
  };
  const rows = tokens.data ?? [];
  return (
    <Section title="Push: LibreHours sends here" testid="push-section">
      <Group justify="space-between" align="flex-start" gap="sm" wrap={mobile ? 'wrap' : 'nowrap'}>
        <Text size="sm" c="dimmed">
          LibreHours signs in with an integration token. It can only send time to this company, and do nothing else here. Keep two while you swap one for another.
        </Text>
        <Button leftSection={<IconPlugConnected size={16} />} onClick={() => setMinting(true)} disabled={!!tokens.error} style={{ flexShrink: 0 }}>
          New token
        </Button>
      </Group>
      {tokens.error ? (
        <Alert color="yellow">{describeError(tokens.error)}</Alert>
      ) : rows.length === 0 ? (
        !tokens.isLoading && (
          <Text size="sm" c="dimmed">
            No tokens yet. Mint one and paste it into LibreHours.
          </Text>
        )
      ) : (
        <Table fz="sm" withTableBorder highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              {!mobile && <Table.Th>Made</Table.Th>}
              <Table.Th>Last used</Table.Th>
              {!mobile && <Table.Th>Expires</Table.Th>}
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((t) => (
              <Table.Tr key={t.id} data-testid="token-row">
                <Table.Td style={{ overflowWrap: 'anywhere' }}>
                  {t.name}
                  {mobile && t.expires_at && (
                    <Text size="xs" c="dimmed">
                      expires <When iso={t.expires_at} />
                    </Text>
                  )}
                </Table.Td>
                {!mobile && (
                  <Table.Td>
                    <When iso={t.created_at} />
                  </Table.Td>
                )}
                <Table.Td>
                  <When iso={t.last_used_at} fallback="never" />
                  {t.last_used_ip && (
                    <Text size="xs" c="dimmed">
                      from {t.last_used_ip}
                    </Text>
                  )}
                </Table.Td>
                {!mobile && <Table.Td>{t.expires_at ? <When iso={t.expires_at} /> : <Text span c="dimmed">never</Text>}</Table.Td>}
                <Table.Td ta="right">
                  <Tooltip label="Revoke">
                    <ActionIcon variant="subtle" color="red" aria-label={`Revoke ${t.name}`} onClick={() => void askRevoke(t)} loading={revoke.isPending && revoke.variables === t.id}>
                      <IconTrash size={16} />
                    </ActionIcon>
                  </Tooltip>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <MintTokenModal opened={minting} onClose={() => setMinting(false)} />
    </Section>
  );
}

function MintTokenModal({ opened, onClose }: { opened: boolean; onClose(): void }) {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const [name, setName] = useState('LibreHours');
  const [ttl, setTtl] = useState('');
  const [minted, setMinted] = useState<MintedIntegrationToken | null>(null);
  useEffect(() => {
    if (!opened) return;
    setMinted(null);
    setName('LibreHours');
    setTtl('');
  }, [opened]);
  const mint = useMutation({
    mutationFn: () => api.createIntegrationToken(co, { scope: 'hours', name: name.trim(), ...(ttl ? { ttl_days: Number(ttl) } : {}) }),
    onSuccess: (m) => {
      setMinted(m);
      void qc.invalidateQueries({ queryKey: qk.integrationTokens(co) });
    },
  });
  // Clear the secret from memory when the dialog goes, whichever way it's closed.
  const close = () => {
    setMinted(null);
    mint.reset();
    onClose();
  };
  return (
    <Modal opened={opened} onClose={close} title={minted ? 'Copy the token now' : 'New token for LibreHours'} centered size={minted ? 'lg' : 'sm'}>
      {minted ? (
        <MintedToken minted={minted} onDone={close} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            mint.mutate();
          }}
        >
          <Stack gap="sm">
            <TextInput label="Name" description="So you'll know it in the list: where that LibreHours is, say." value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={100} data-autofocus />
            <Select label="Stops working" data={EXPIRY} value={ttl} onChange={(v) => setTtl(v ?? '')} allowDeselect={false} />
            {mint.error && <Alert color="red">{tokenError(mint.error)}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" loading={mint.isPending} disabled={!name.trim()}>
                Mint token
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}

/** The one showing of a minted token, with what LibreHours needs beside it. */
function MintedToken({ minted, onDone }: { minted: MintedIntegrationToken; onDone(): void }) {
  const co = useCompanyId();
  const origin = typeof window !== 'undefined' && /^https?:/.test(window.location.origin) ? window.location.origin : null;
  return (
    <Stack gap="md" data-testid="minted-token">
      <Alert color="yellow" variant="light">
        This is the only time the token is shown. It isn't stored here, so if you lose it, revoke it and mint another.
      </Alert>
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <TextInput label="Token" value={minted.token} readOnly style={{ flex: 1, minWidth: 0 }} styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton value={minted.token}>
          {({ copied, copy }) => (
            <Button variant={copied ? 'light' : 'default'} color={copied ? 'teal' : undefined} leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
        </CopyButton>
      </Group>
      <Text size="sm">
        Give it to LibreHours as the environment variable <Code>LIBREBOOKS_TOKEN</Code>, then restart LibreHours. It also needs {origin ? 'this server’s address and ' : ''}this company's id:
      </Text>
      <Stack gap={4}>
        {origin && <CopyLine label="Address" value={origin} />}
        <CopyLine label="Company id" value={co} />
      </Stack>
      <Group justify="flex-end">
        <Button onClick={onDone}>Done</Button>
      </Group>
    </Stack>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  return (
    <Group gap="xs" wrap="nowrap">
      <Text size="sm" c="dimmed" w={90} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Code style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{value}</Code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Copied' : 'Copy'}>
            <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
              {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Group>
  );
}
