// My Feedback (the avatar menu, and "See My Feedback" after sending): what I
// sent from this server, newest first, and whether a release fixed it.
// Releases name fixes by fix tag (plans/feedback.md), and the server checks
// them daily; nothing about the feedback is sent anywhere to ask.

import { Alert, Anchor, Badge, Card, Group, Image, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useApi } from '~/api/context';
import { describeError } from '~/api/errors';
import { useMyFeedback, useSession } from '~/api/hooks';
import type { FeedbackItem } from '~/api/types';
import { useIsMobile } from '~/lib/useMobile';
import { When } from '~/screens/admin/common';
import classes from '~/screens/screens.module.css';
import { useWindow } from '~/windows/WindowsProvider';
import { type FeedbackStatus, feedbackStatus, statusLabel } from './status';

const STATUS_COLOR: Record<FeedbackStatus['kind'], string> = { open: 'gray', resolved: 'blue', fixed: 'teal' };

export function MyFeedback() {
  const win = useWindow();
  const api = useApi();
  const mobile = useIsMobile();
  const session = useSession();
  const items = useMyFeedback();
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.health(), staleTime: 5 * 60_000 });
  useEffect(() => win.setTitle('My Feedback'), []); // eslint-disable-line react-hooks/exhaustive-deps
  const running = health.data?.version ?? null;

  return (
    <Stack p={mobile ? 'sm' : 'md'} gap="md" className={classes.page} data-testid="my-feedback">
      <div>
        <Title order={3}>My Feedback</Title>
        <Text size="sm" c="dimmed">
          What you’ve sent with the Feedback button. When a release fixes something, it says so here.
        </Text>
      </div>
      {session.data && !session.data.feedback && <Alert color="gray">This server doesn’t collect feedback.</Alert>}
      {items.error && <Alert color="red">{describeError(items.error)}</Alert>}
      {items.data?.length === 0 && (
        <Text c="dimmed" size="sm">
          Nothing yet. Press Feedback at the top, then click what you want to say something about.
        </Text>
      )}
      {items.data?.map((item) => <FeedbackCard key={item.id} item={item} running={running} />)}
    </Stack>
  );
}

function FeedbackCard({ item, running }: { item: FeedbackItem; running: string | null }) {
  const api = useApi();
  const status = feedbackStatus(item, running);
  const t = item.context.target;
  const what = t ? (t.name ?? t.text ?? t.role ?? t.tag) : null;
  const where = [what && `“${what}”`, item.context.window && `in ${item.context.window}`].filter(Boolean).join(' ');
  return (
    <Card withBorder padding="sm" data-testid="feedback-item">
      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="sm">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed">
            <When iso={item.created_at} />
            {where && ` · ${where}`}
            {item.company && ` · ${item.company.name}`}
          </Text>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {item.comment}
          </Text>
          <Text size="xs" c="dimmed">
            Fix tag <code>{item.fix_tag}</code>
            {item.forward?.last_error && !item.forward.sent_at ? ' · not yet passed on to the developers' : ''}
          </Text>
        </Stack>
        <Badge color={STATUS_COLOR[status.kind]} variant="light" style={{ flexShrink: 0 }} data-testid="feedback-status">
          {statusLabel(status)}
        </Badge>
      </Group>
      {item.has_screenshot && (
        <Anchor href={api.feedbackScreenshotUrl(item.id)} target="_blank" rel="noreferrer" mt="xs" display="block" w="fit-content">
          <Image src={api.feedbackScreenshotUrl(item.id)} alt="The screenshot sent with it" mah={120} w="auto" fit="contain" radius="sm" style={{ border: '1px solid var(--mantine-color-default-border)' }} />
        </Anchor>
      )}
    </Card>
  );
}
