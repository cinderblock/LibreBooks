// "From LibreHours": shown on a time transaction that came in through the
// LibreHours exchange, with a link to the entry and whatever detail LibreHours
// sent (start and stop times, who approved it). Editing stays allowed; the
// exchange sends the books' changes back to LibreHours.

import { Alert, Anchor, Group, Text } from '@mantine/core';
import { IconClockHour4, IconExternalLink } from '@tabler/icons-react';
import type { Txn } from '~/api/types';
import { formatSegment, hoursOrigin } from '~/lib/librehours';

export function HoursOriginNote({ txn }: { txn: Pick<Txn, 'extra' | 'lines'> }) {
  const origin = hoursOrigin(txn);
  if (!origin) return null;
  return (
    <Alert variant="light" color="teal" icon={<IconClockHour4 size={18} />} title="From LibreHours" data-testid="hours-origin">
      <Text size="sm">Changes made to this time in the books go back to LibreHours.</Text>
      {(origin.segments.length > 0 || origin.approvedBy) && (
        <Group gap="lg" mt={6} style={{ rowGap: 2 }}>
          {origin.segments.length > 0 && (
            <Text size="sm">
              <Text span c="dimmed">
                Worked{' '}
              </Text>
              {origin.segments.map(formatSegment).join(', ')}
            </Text>
          )}
          {origin.approvedBy && (
            <Text size="sm">
              <Text span c="dimmed">
                Approved by{' '}
              </Text>
              {origin.approvedBy}
            </Text>
          )}
        </Group>
      )}
      {origin.url && (
        <Anchor href={origin.url} target="_blank" rel="noopener noreferrer" size="sm" mt={6} display="inline-flex" style={{ alignItems: 'center', gap: 4 }}>
          Open the entry in LibreHours <IconExternalLink size={14} />
        </Anchor>
      )}
    </Alert>
  );
}
