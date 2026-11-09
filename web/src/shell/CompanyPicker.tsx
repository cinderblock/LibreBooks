// `/`: who am I, which companies can I open. One company goes straight in
// (unless `/companies` asked for the list); no session goes to sign in. Server
// admins can start a company here: a new one from its information
// (`POST /companies`), or a `.lbk` company file (`POST /companies/import`);
// either way it is a NEW company, nothing existing is replaced, and the picker
// opens it.

import { Alert, Anchor, Button, Card, Center, FileInput, Group, Loader, Modal, Stack, Text, TextInput, Paper } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAppWindow, IconBuildingStore, IconChevronRight, IconFolderOpen, IconPlus } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { blankCompanyInfo } from '~/api/blank';
import { useApi } from '~/api/context';
import { describeError, isApiError } from '~/api/errors';
import { useSession } from '~/api/hooks';
import { sk } from '~/api/keys';
import type { CompanyInfo, CompanySummary, Session } from '~/api/types';
import { formatBytes } from '~/lib/format';
import { openNewWindow, wantsNewWindow } from '~/lib/newWindow';
import { useIsMobile } from '~/lib/useMobile';
import { CompanyInfoFields } from '~/screens/CompanyInfoFields';
import { AlphaTitle } from '~/alpha/AlphaNotice';
import classes from './shell.module.css';

export function CompanyPicker({ force = false }: { /** Always show the list (the user menu's "Open another company"), even with one company. */ force?: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const session = useSession();
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const mobile = useIsMobile();
  if (session.isLoading) {
    return (
      <Center h="100dvh">
        <Loader />
      </Center>
    );
  }
  if (session.error) {
    if (isApiError(session.error) && session.error.code === 'unauthenticated') return <Navigate to="/signin" replace />;
    return (
      <Center h="100dvh" p="md">
        <Stack maw={460}>
          <AlphaTitle>LibreBooks</AlphaTitle>
          <Alert color="red" title="Can't reach the server">
            {describeError(session.error)}
          </Alert>
          <Text size="sm" c="dimmed">
            To try the interface without a server, open it in{' '}
            <Anchor href="/?fixtures=1">fixture mode</Anchor> (synthetic demo books held in memory).
          </Text>
        </Stack>
      </Center>
    );
  }
  const companies = session.data?.companies ?? [];
  const admin = session.data?.user.role === 'admin';
  if (!force && companies.length === 1) return <Navigate to={`/c/${encodeURIComponent(companies[0]!.id)}/home`} replace />;
  /**
   * A company made just now: the server's answer is what `GET /companies`
   * lists for it, so the session knows it before the refetch confirms.
   */
  const openNew = (company: CompanySummary) => {
    qc.setQueryData<Session>(sk.session, (s) => (s && !s.companies.some((c) => c.id === company.id) ? { ...s, companies: [...s.companies, company] } : s));
    void qc.invalidateQueries({ queryKey: sk.session });
    navigate(`/c/${encodeURIComponent(company.id)}/home`);
  };
  return (
    <Center h="100dvh" p="md" className="lb-welcome">
      <Paper withBorder p="xl" radius="lg" shadow="lg" w={500} maw="100%">
      <Stack data-testid="company-picker">
        <AlphaTitle>Open a company</AlphaTitle>
        {companies.length === 0 && (
          <Text c="dimmed">
            You don't have access to any company yet.
            {admin ? ' Create one below, or open a company file.' : ''}
          </Text>
        )}
        {companies.map((c) => (
          <Card key={c.id} withBorder p="xs" data-testid="company-row">
            <Group gap="xs" wrap="nowrap">
              <Button
                variant="subtle"
                color="gray"
                c="var(--mantine-color-text)"
                justify="flex-start"
                leftSection={<IconBuildingStore size={18} color="var(--mantine-primary-color-filled)" />}
                rightSection={<IconChevronRight size={16} className={classes.go} />}
                className={classes.company}
                style={{ flex: 1 }}
                onClick={(e) => (wantsNewWindow(e) ? openNewWindow(home(c.id)) : navigate(home(c.id)))}
                onAuxClick={(e) => {
                  if (e.button === 1) openNewWindow(home(c.id));
                }}
              >
                {c.name}
              </Button>
              {/* Another company open beside this window's (a new window in the desktop app, a new tab in a browser). */}
              {!mobile && (
                <Button variant="default" size="xs" leftSection={<IconAppWindow size={14} />} onClick={() => openNewWindow(home(c.id))} aria-label={`Open ${c.name} in a new window`}>
                  New window
                </Button>
              )}
            </Group>
          </Card>
        ))}
        {admin && (
          <Group gap="xs" mt="sm">
            <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>
              New company…
            </Button>
            <Button variant="default" leftSection={<IconFolderOpen size={16} />} onClick={() => setImporting(true)}>
              Open a .lbk file…
            </Button>
          </Group>
        )}
        <NewCompanyModal opened={creating} onClose={() => setCreating(false)} onCreated={openNew} />
        <ImportCompanyModal opened={importing} onClose={() => setImporting(false)} onCreated={openNew} />
      </Stack>
      </Paper>
    </Center>
  );
}

const home = (id: string) => `/c/${encodeURIComponent(id)}/home`;

/** QBD's New Company: the information, then the books are empty and ready. */
function NewCompanyModal({ opened, onClose, onCreated }: { opened: boolean; onClose(): void; onCreated(company: CompanySummary): void }) {
  const api = useApi();
  const [draft, setDraft] = useState<CompanyInfo>(() => blankCompanyInfo(''));
  useEffect(() => {
    if (opened) setDraft(blankCompanyInfo(''));
  }, [opened]);
  const create = useMutation({
    mutationFn: () => api.createCompany({ ...draft, name: draft.name.trim() }),
    onSuccess: (company) => {
      notifications.show({ message: `"${company.name}" is ready. Its chart of accounts is empty; add accounts as you go, or import from QuickBooks.`, color: 'teal', autoClose: 8_000 });
      onClose();
      onCreated(company);
    },
  });
  const field = (name: string) => (isApiError(create.error) && (create.error.detail as { field?: string } | undefined)?.field === name ? create.error.message : undefined);
  const named = !!draft.name.trim();
  return (
    <Modal opened={opened} onClose={onClose} title="New company" size="lg" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (named) create.mutate();
        }}
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            A new, empty company beside the ones you have. Everything here can be changed later under Company → Company Information.
          </Text>
          <CompanyInfoFields draft={draft} onChange={setDraft} fieldError={field} />
          {create.error && !field('name') && !field('fiscal_year_start_month') && <Alert color="red">{describeError(create.error)}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending} disabled={!named}>
              Create company
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** A `.lbk` (from Backups → Export, or the desktop app) becomes a new company. */
function ImportCompanyModal({ opened, onClose, onCreated }: { opened: boolean; onClose(): void; onCreated(company: CompanySummary): void }) {
  const api = useApi();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  useEffect(() => {
    if (opened) {
      setFile(null);
      setName('');
    }
  }, [opened]);
  const run = useMutation({
    mutationFn: () => api.importCompany(file!, name.trim() || null),
    onSuccess: (r) => {
      notifications.show({ message: `"${r.name}" is a new company, from a file made with LibreBooks ${r.from.app_version} on ${r.from.created_at.slice(0, 10)}.`, color: 'teal', autoClose: 8_000 });
      onClose();
      // The import answers `{ id, name, from }` without a role; only a server admin can import, and the importer is the new company's admin.
      onCreated({ id: r.id, name: r.name, role: 'admin' });
    },
  });
  const suggested = file ? file.name.replace(/\.lbk$/i, '') : '';
  return (
    <Modal opened={opened} onClose={onClose} title="Open a company file" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (file) run.mutate();
        }}
      >
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            A <b>.lbk</b> company file (Backups → Export company file, or the desktop app) becomes a <b>new</b> company here. Nothing you already have is replaced.
          </Text>
          <FileInput label="Company file" placeholder="Choose a .lbk file" accept=".lbk,application/zip" value={file} onChange={setFile} clearable description={file ? `${formatBytes(file.size)}; large files take a while to upload` : undefined} aria-label="Company file" />
          <TextInput label="Name for the company" placeholder={suggested || 'The name in the file'} value={name} onChange={(e) => setName(e.currentTarget.value)} aria-label="Name for the company" />
          {run.error && (
            <Alert color="red">
              {isApiError(run.error) && run.error.code === 'damaged' ? `That file isn't a sound LibreBooks company file: ${run.error.message}` : describeError(run.error)}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={run.isPending} disabled={!file}>
              Open as a new company
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
