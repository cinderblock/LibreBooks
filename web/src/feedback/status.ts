// Where a piece of feedback stands, as My Feedback says it.

import type { FeedbackItem } from '~/api/types';

/** Compare two versions (`v0.1.0-alpha.3`, `0.1.0`) the semver way; null if either isn't one. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i]! - pb.core[i]!;
    if (d) return Math.sign(d);
  }
  // A prerelease sorts before its release.
  if (!pa.pre.length || !pb.pre.length) return Math.sign(pb.pre.length - pa.pre.length);
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return Math.sign(nx - ny);
    } else if (nx !== null) return -1;
    else if (ny !== null) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function parse(v: string): { core: number[]; pre: string[] } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

export type FeedbackStatus =
  | { kind: 'open' }
  | { kind: 'resolved' }
  /** A release fixed it; `have` says whether this server runs that release or later (null: can't tell). */
  | { kind: 'fixed'; release: string; have: boolean | null };

/** Where `item` stands, given the version this server runs. */
export function feedbackStatus(item: FeedbackItem, running: string | null): FeedbackStatus {
  if (item.fixed_in) {
    const cmp = running ? compareVersions(running, item.fixed_in) : null;
    return { kind: 'fixed', release: item.fixed_in, have: cmp === null ? null : cmp >= 0 };
  }
  return item.resolved_at ? { kind: 'resolved' } : { kind: 'open' };
}

/** The words for a status. */
export function statusLabel(s: FeedbackStatus): string {
  switch (s.kind) {
    case 'open':
      return 'Open';
    case 'resolved':
      return 'Looked at';
    case 'fixed':
      return s.have === false ? `Fixed in ${s.release}: update to get it` : `Fixed in ${s.release}`;
  }
}
