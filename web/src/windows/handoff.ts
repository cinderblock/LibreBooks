// Handing an unsaved transaction to a form window.
//
// "Enter now" on a memorized transaction, "Add more details" on a bank feed
// line and a register's QuickZoom into a new entry all need to open a form
// *prefilled* with a `Txn` that isn't saved yet. The window system identifies
// windows by URL, and a whole transaction doesn't belong in one; so the caller
// stashes it here, opens `/forms/<kind>/new?draft=<token>`, and the form takes
// it on mount. Tokens are single-use: a reload of that URL shows an empty form
// rather than re-entering something that may already have been saved.
//
// The form reads the stash while rendering (`peekTxn`) and removes it once it
// has mounted (`dropTxn`): React may render a new window more than once before
// keeping it (StrictMode, or while its code loads), and a render that took the
// draft and was then thrown away would leave the real one an empty form.

import type { Txn } from '~/api/types';

const stash = new Map<string, Txn>();

export function stashTxn(txn: Txn): string {
  const token = crypto.randomUUID();
  stash.set(token, txn);
  return token;
}

/** The stashed transaction, left in place (render-safe). */
export function peekTxn(token: string | undefined | null): Txn | null {
  return token ? (stash.get(token) ?? null) : null;
}

/** Use up a token: call once the form holding its transaction has mounted. */
export function dropTxn(token: string | undefined | null): void {
  if (token) stash.delete(token);
}
