// QBD's New Company, from the company picker (server admins): start fresh
// from typed-in information, or from QuickBooks. From QuickBooks reads the
// QuickBooks company's information and preferences (`POST
// /companies/qbd/preview`; the bridge or the SDK, nothing written) into the
// same form, still editable; creating the company saves that connection as
// its import settings (`POST /companies` with `import`), and, if asked, starts
// the full import and opens the Import window to follow it. The Web Connector
// can't be asked before a company exists: the user names the company, and its
// first sync brings the information in.

import { Alert, Button, Checkbox, Group, Modal, PasswordInput, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconDownload } from '@tabler/icons-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { blankCompanyInfo, blankConnection } from '~/api/blank';
import { useApi } from '~/api/context';
import { describeError, isApiError } from '~/api/errors';
import { sk } from '~/api/keys';
import type { CompanyInfo, CompanySummary, ImportSettings, QbdHost, QbdPreview, QbdTransport } from '~/api/types';
import { CompanyFileField } from '~/screens/admin/Import';
import { CompanyInfoFields } from '~/screens/CompanyInfoFields';

type Start = 'fresh' | 'qbd';

const TRANSPORTS: { value: QbdTransport; label: string }[] = [
  { value: 'sdk', label: 'QuickBooks on this computer' },
  { value: 'bridge', label: 'Bridge' },
  { value: 'qbwc', label: 'Web Connector' },
];

/** What's missing before QuickBooks can be asked, in words (the server is the judge). */
export function connectionProblems(c: ImportSettings, key: string, host: QbdHost | undefined): string[] {
  const out: string[] = [];
  if (c.transport === 'bridge') {
    if (!c.bridge.url.trim()) out.push('the bridge URL');
    if (!key.trim()) out.push("the bridge's key");
  } else if (c.transport === 'sdk' && host && host.quickbooks.length > 1 && c.sdk.quickbooks === null) {
    out.push('which QuickBooks');
  }
  return out;
}

/** Created: the company, and whether its import started. */
interface Made {
  company: CompanySummary;
  syncing: boolean;
}

export function NewCompanyModal({ opened, onClose, onCreated }: { opened: boolean; onClose(): void; onCreated(company: CompanySummary, path?: string): void }) {
  const api = useApi();
  const [start, setStart] = useState<Start>('fresh');
  const [draft, setDraft] = useState<CompanyInfo>(() => blankCompanyInfo(''));
  const [conn, setConn] = useState<ImportSettings>(() => blankConnection('bridge'));
  const [touched, setTouched] = useState(false);
  const [key, setKey] = useState('');
  const [read, setRead] = useState<QbdPreview | null>(null);
  const [importNow, setImportNow] = useState(true);
  const host = useQuery({ queryKey: sk.qbdHost, queryFn: () => api.qbdHost(), enabled: opened && start === 'qbd', staleTime: 60_000 });
  useEffect(() => {
    if (!opened) return;
    setStart('fresh');
    setDraft(blankCompanyInfo(''));
    setConn(blankConnection('bridge'));
    setTouched(false);
    setKey('');
    setRead(null);
    setImportNow(true);
  }, [opened]);
  // On the QuickBooks machine (the desktop app there), the SDK is the natural way in.
  useEffect(() => {
    if (!touched && host.data?.sdk_available) setConn((c) => ({ ...c, transport: 'sdk' }));
  }, [host.data, touched]);
  const qbd = start === 'qbd';
  const transport = conn.transport;
  /** A change to the connection: what was read came from the old one. */
  const editConn = (next: ImportSettings) => {
    setTouched(true);
    setConn(next);
    setRead(null);
    preview.reset();
  };
  const preview = useMutation({
    mutationFn: () => api.qbdPreview({ settings: conn, bridge_key: key.trim() || undefined }),
    // QuickBooks' information, keeping the colour chosen here (QuickBooks has none).
    onSuccess: (p) => {
      setRead(p);
      setDraft((d) => ({ ...p.info, theme_color: d.theme_color }));
    },
  });
  const create = useMutation({
    mutationFn: async (): Promise<Made> => {
      const info = { ...draft, name: draft.name.trim() };
      const company = await api.createCompany(info, qbd ? { settings: conn, bridge_key: key.trim() || null } : null);
      if (!qbd || !importNow || transport === 'qbwc') return { company, syncing: false };
      try {
        await api.qbdSync(company.id);
        return { company, syncing: true };
      } catch (e) {
        // The company is made; the import can be started from its Import window.
        notifications.show({ title: "The import didn't start", message: describeError(e), color: 'red', autoClose: 10_000 });
        return { company, syncing: false };
      }
    },
    onSuccess: ({ company, syncing }) => {
      const message = !qbd
        ? `"${company.name}" is ready. Its chart of accounts is empty; add accounts as you go, or import from QuickBooks.`
        : syncing
          ? `"${company.name}" is ready, and its lists and transactions are coming in from QuickBooks.`
          : transport === 'qbwc'
            ? `"${company.name}" is ready. Download its .qwc file, add it to the Web Connector, set the password, and sync.`
            : `"${company.name}" is ready, connected to QuickBooks. Sync when you're ready.`;
      notifications.show({ message, color: 'teal', autoClose: 10_000 });
      onClose();
      onCreated(company, qbd ? `/import/qbd${transport === 'qbwc' ? '?tab=settings' : ''}` : undefined);
    },
  });
  const field = (name: string) => (isApiError(create.error) && (create.error.detail as { field?: string } | undefined)?.field === name ? create.error.message : undefined);
  const named = !!draft.name.trim();
  const missing = connectionProblems(conn, key, host.data);
  // From QuickBooks, the form shows once QuickBooks has answered (or, for the Web Connector, at once: it can't be asked yet).
  const showInfo = !qbd || read !== null || transport === 'qbwc';
  const canCreate = named && showInfo && (!qbd || missing.length === 0);
  const transports = TRANSPORTS.filter((t) => t.value !== 'sdk' || host.data?.sdk_available);
  return (
    <Modal opened={opened} onClose={onClose} title="New company" size="lg" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canCreate) create.mutate();
        }}
      >
        <Stack gap="sm">
          <SegmentedControl
            fullWidth
            data={[
              { value: 'fresh', label: 'Start fresh' },
              { value: 'qbd', label: 'From QuickBooks' },
            ]}
            value={start}
            onChange={(v) => setStart(v as Start)}
            aria-label="How to start the company"
          />
          {qbd ? (
            <>
              <Text size="sm" c="dimmed">
                LibreBooks reads the company's information from QuickBooks (name, address, EIN, fiscal year, preferences), then imports its lists and transactions. It only reads; QuickBooks is left as it is.
              </Text>
              {host.error && <Alert color="red">{describeError(host.error)}</Alert>}
              <SegmentedControl fullWidth data={transports} value={transport} onChange={(v) => editConn({ ...conn, transport: v as QbdTransport })} aria-label="How to reach QuickBooks" />
              <ConnectionFields conn={conn} onChange={editConn} keyValue={key} onKey={(k) => { setKey(k); setRead(null); preview.reset(); }} host={host.data} />
              {transport !== 'qbwc' && (
                <Group gap="xs">
                  <Button variant={read ? 'default' : 'filled'} leftSection={read ? <IconCheck size={16} /> : <IconDownload size={16} />} loading={preview.isPending} disabled={missing.length > 0} onClick={() => preview.mutate()}>
                    {read ? 'Read again' : 'Read from QuickBooks'}
                  </Button>
                  {missing.length > 0 && (
                    <Text size="xs" c="dimmed">
                      Needs {missing.join(' and ')}.
                    </Text>
                  )}
                </Group>
              )}
              {preview.error && <Alert color="red" title="QuickBooks didn't answer">{describeError(preview.error)}</Alert>}
              {read && read.already.length > 0 && (
                <Alert color="yellow" title="Already here">
                  This QuickBooks company's books are already in {read.already.map((c) => `"${c.name}"`).join(', ')}. Another company makes a separate copy; to bring that one up to date, sync it from its Import window instead.
                </Alert>
              )}
              {read && (
                <Text size="sm" c="dimmed" data-testid="qbd-read">
                  Read from QuickBooks. Check it over; anything here can be changed now or later under Company → Company Information.
                </Text>
              )}
            </>
          ) : (
            <Text size="sm" c="dimmed">
              A new, empty company beside the ones you have. Everything here can be changed later under Company → Company Information.
            </Text>
          )}
          {showInfo && <CompanyInfoFields draft={draft} onChange={setDraft} fieldError={field} autoFocusName={!qbd} />}
          {qbd && transport !== 'qbwc' && showInfo && <Checkbox label="Import the lists and transactions now" description="Opens the Import window to follow it. Large companies take a while." checked={importNow} onChange={(e) => setImportNow(e.currentTarget.checked)} />}
          {qbd && transport === 'qbwc' && (
            <Text size="xs" c="dimmed">
              Next, in the company's Import window: download its .qwc file, add it to the Web Connector, and set the password. The first sync fills in the rest of the company's information.
            </Text>
          )}
          {create.error && !field('name') && !field('fiscal_year_start_month') && <Alert color="red">{describeError(create.error)}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending} disabled={!canCreate}>
              Create company
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** How to reach QuickBooks, for the chosen transport. */
function ConnectionFields({ conn, onChange, keyValue, onKey, host }: { conn: ImportSettings; onChange(c: ImportSettings): void; keyValue: string; onKey(k: string): void; host: QbdHost | undefined }) {
  if (conn.transport === 'bridge') {
    return (
      <Stack gap="xs">
        <TextInput label="Bridge URL" placeholder="http://192.168.1.40:8750" value={conn.bridge.url} onChange={(e) => onChange({ ...conn, bridge: { ...conn.bridge, url: e.currentTarget.value } })} aria-label="Bridge URL" />
        <PasswordInput label="Bridge key" description="The shared key the bridge prints when it starts. It's kept as a secret on the server." value={keyValue} onChange={(e) => onKey(e.currentTarget.value)} aria-label="Bridge key" />
      </Stack>
    );
  }
  if (conn.transport === 'sdk') {
    const installs = host?.quickbooks ?? [];
    return (
      <Stack gap="xs">
        <Text size="sm" c="dimmed">
          QuickBooks must be running on this computer with the company open (or give the company file below), and no other QuickBooks version beside it. The first time, QuickBooks asks whether to let LibreBooks read it.
        </Text>
        {installs.length > 1 && (
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Which QuickBooks
            </Text>
            <SegmentedControl
              data={installs.map((q) => ({ value: String(q.major), label: `${q.product}${q.running ? ' (running)' : ''}` }))}
              value={conn.sdk.quickbooks !== null ? String(conn.sdk.quickbooks) : ''}
              onChange={(v) => onChange({ ...conn, sdk: { ...conn.sdk, quickbooks: Number(v) } })}
              aria-label="Which QuickBooks"
            />
          </Stack>
        )}
        {installs.length === 0 && host && <Alert color="yellow">No QuickBooks is installed on this computer.</Alert>}
        <CompanyFileField value={conn.company_file} onChange={(company_file) => onChange({ ...conn, company_file })} />
      </Stack>
    );
  }
  return (
    <Text size="sm" c="dimmed">
      QuickBooks' Web Connector polls this server, so it can only be set up once the company exists. Name the company below; its Import window opens next, with the .qwc file and password.
    </Text>
  );
}
