import { describe, expect, test } from 'bun:test';
import type { FeedbackItem } from '~/api/types';
import { compareVersions, feedbackStatus, statusLabel } from './status';

describe('compareVersions', () => {
  test('orders releases and prereleases the semver way', () => {
    expect(compareVersions('0.1.0', 'v0.1.0')).toBe(0);
    expect(compareVersions('0.1.0-alpha.3', '0.1.0')).toBe(-1);
    expect(compareVersions('0.1.0-alpha.10', '0.1.0-alpha.3')).toBe(1);
    expect(compareVersions('0.1.0-alpha', '0.1.0-alpha.1')).toBe(-1);
    expect(compareVersions('0.1.0-alpha.1', '0.1.0-beta')).toBe(-1);
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1);
    expect(compareVersions('dev', '0.1.0')).toBeNull();
  });
});

describe('feedbackStatus', () => {
  const item = (over: Partial<FeedbackItem>) => ({ fixed_in: null, resolved_at: null, ...over }) as FeedbackItem;

  test('says whether the fix is here yet', () => {
    const fixed = item({ fixed_in: 'v0.1.0-alpha.4' });
    expect(statusLabel(feedbackStatus(fixed, '0.1.0-alpha.3'))).toBe('Fixed in v0.1.0-alpha.4: update to get it');
    expect(statusLabel(feedbackStatus(fixed, '0.1.0-alpha.4'))).toBe('Fixed in v0.1.0-alpha.4');
    expect(feedbackStatus(fixed, null)).toEqual({ kind: 'fixed', release: 'v0.1.0-alpha.4', have: null });
  });

  test('open and looked at', () => {
    expect(feedbackStatus(item({}), '0.1.0').kind).toBe('open');
    expect(feedbackStatus(item({ resolved_at: '2026-12-07T20:00:00Z' }), '0.1.0').kind).toBe('resolved');
  });
});
