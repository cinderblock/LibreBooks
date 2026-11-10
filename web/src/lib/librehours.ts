// Time that came in from LibreHours (plans/librehours-integration.md). The
// transaction's `extra.librehours` names the entry (`entry_id`, the
// `hours_instance` it came from); the line's `extra.librehours` holds what
// else LibreHours sent, all optional: the entry's address (`url`), its start
// and stop times (`segments`) and who approved it (`approved_by`). Nothing of
// it is ever in the notes, which print on invoices.

import type { HoursPullReport, Txn } from '~/api/types';

export interface HoursSegment {
  start: string;
  end: string | null;
}

export interface HoursOrigin {
  entryId: string;
  /** The entry in LibreHours, when it sent its address (http(s) only). */
  url: string | null;
  segments: HoursSegment[];
  approvedBy: string | null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A link we'd put in an `href`: http(s) only, so nothing LibreHours sends can run script. */
function safeUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** One segment, however LibreHours spelled its ends (`start`/`end`, `started_at`/`ended_at`, `stop`). */
function segment(v: unknown): HoursSegment | null {
  const o = obj(v);
  if (!o) return null;
  const start = str(o.start) ?? str(o.started_at) ?? str(o.from);
  if (!start || Number.isNaN(new Date(start).getTime())) return null;
  const end = str(o.end) ?? str(o.ended_at) ?? str(o.stop) ?? str(o.to);
  return { start, end: end && !Number.isNaN(new Date(end).getTime()) ? end : null };
}

/** Where this transaction's time came from, or null when it wasn't LibreHours. */
export function hoursOrigin(txn: Pick<Txn, 'extra' | 'lines'>): HoursOrigin | null {
  const entryId = str(obj(obj(txn.extra)?.librehours)?.entry_id);
  if (!entryId) return null;
  const detail = txn.lines.map((l) => obj(obj(l.extra)?.librehours)).find((d) => d) ?? null;
  const segments = Array.isArray(detail?.segments) ? detail.segments.map(segment).filter((s): s is HoursSegment => !!s) : [];
  return { entryId, url: safeUrl(detail?.url), segments, approvedBy: str(detail?.approved_by) };
}

/** `9:00 AM–11:15 AM` in local time; an open end (a timer still running when sent) reads `9:00 AM–`. */
export function formatSegment(s: HoursSegment): string {
  const t = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${t(s.start)}–${s.end ? t(s.end) : ''}`;
}

/** What one pull moved, in a line: "3 records (1 refused) · 1 change sent back · lists sent". */
export function describePullReport(r: HoursPullReport): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  const held = [r.refused ? `${r.refused} refused` : '', r.conflicts ? n(r.conflicts, 'conflict') : ''].filter(Boolean);
  parts.push(`${n(r.records, 'record')} from LibreHours${held.length ? ` (${held.join(', ')})` : ''}`);
  if (r.jobs) parts.push(n(r.jobs, 'job request'));
  parts.push(`${n(r.books_changes, 'change')} sent back`);
  if (r.sent_lists) parts.push('lists sent');
  return parts.join(' · ');
}
