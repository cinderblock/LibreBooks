import { describe, expect, test } from 'bun:test';
import { blankLine, blankTxn } from '~/api/blank';
import { describePullReport, formatSegment, hoursOrigin } from './librehours';

const timeTxn = (extra: unknown, lineExtra: unknown) => {
  const t = blankTxn('TimeTracking', '2026-11-09');
  return { ...t, extra: extra as Record<string, unknown> | null, lines: [{ ...blankLine('Item'), extra: lineExtra as Record<string, unknown> | null }] };
};

describe('hoursOrigin', () => {
  test('not from LibreHours: null', () => {
    expect(hoursOrigin(timeTxn(null, null))).toBeNull();
    expect(hoursOrigin(timeTxn({ librehours: {} }, null))).toBeNull();
    expect(hoursOrigin(timeTxn({ other: { entry_id: 'x' } }, null))).toBeNull();
  });
  test('the entry alone, with no detail', () => {
    expect(hoursOrigin(timeTxn({ librehours: { entry_id: 'e1', hours_instance: 'lh' } }, null))).toEqual({ entryId: 'e1', url: null, segments: [], approvedBy: null });
  });
  test('the detail from the line: link, segments however spelled, approver', () => {
    const o = hoursOrigin(
      timeTxn(
        { librehours: { entry_id: 'e1' } },
        {
          librehours: {
            url: 'https://time.example.com/entries/e1',
            segments: [{ start: '2026-11-09T16:00:00Z', end: '2026-11-09T18:00:00Z' }, { started_at: '2026-11-09T19:00:00Z', ended_at: null }, { start: 'not a time' }, 'junk'],
            approved_by: 'Jordan Lee',
          },
        },
      ),
    )!;
    expect(o.url).toBe('https://time.example.com/entries/e1');
    expect(o.segments).toEqual([
      { start: '2026-11-09T16:00:00Z', end: '2026-11-09T18:00:00Z' },
      { start: '2026-11-09T19:00:00Z', end: null },
    ]);
    expect(o.approvedBy).toBe('Jordan Lee');
    expect(formatSegment(o.segments[1]!)).toMatch(/–$/);
  });
  test('only http(s) links are kept', () => {
    expect(hoursOrigin(timeTxn({ librehours: { entry_id: 'e1' } }, { librehours: { url: 'javascript:alert(1)' } }))!.url).toBeNull();
    expect(hoursOrigin(timeTxn({ librehours: { entry_id: 'e1' } }, { librehours: { url: 'not a url' } }))!.url).toBeNull();
  });
});

describe('describePullReport', () => {
  test('says what moved, and what was held back only when something was', () => {
    expect(describePullReport({ hours_instance: 'lh', records: 3, refused: 1, conflicts: 2, jobs: 0, books_changes: 1, sent_lists: true })).toBe('3 records from LibreHours (1 refused, 2 conflicts) · 1 change sent back · lists sent');
    expect(describePullReport({ hours_instance: 'lh', records: 1, refused: 0, conflicts: 0, jobs: 2, books_changes: 0, sent_lists: false })).toBe('1 record from LibreHours · 2 job requests · 0 changes sent back');
  });
});
