import { describe, expect, test } from 'bun:test';
import { createPreviewStore } from './previewStore';

describe('preview store', () => {
  test('a window that previews has a subject or null; one that does not has none', () => {
    const s = createPreviewStore();
    expect(s.get('accounts')).toBeUndefined();
    s.set('accounts', null);
    expect(s.get('accounts')).toBeNull();
    s.set('accounts', { kind: 'account', id: 'a1' });
    expect(s.get('accounts')).toEqual({ kind: 'account', id: 'a1' });
    s.remove('accounts');
    expect(s.get('accounts')).toBeUndefined();
  });

  test('the same subject again changes nothing, so the pane does not redraw', () => {
    const s = createPreviewStore();
    let calls = 0;
    s.subscribe(() => calls++);
    s.set('w', { kind: 'txn', id: 't1' });
    const first = s.get('w');
    s.set('w', { kind: 'txn', id: 't1' });
    expect(s.get('w')).toBe(first!);
    expect(calls).toBe(1);
    s.set('w', { kind: 'txn', id: 't2' });
    expect(calls).toBe(2);
  });
});
