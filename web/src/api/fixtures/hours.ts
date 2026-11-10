// FIXTURE ONLY: the LibreHours exchange's admin side in memory — the settings
// (validated as `PUT /hours-exchange` does), the write-only pull key, the
// integration tokens a pushing LibreHours uses (minted once, listed without the
// secret, five live at most, revocable), and a pull that "talks" to a pretend
// LibreHours and records its status. Shapes follow plans/api.md "The
// LibreHours exchange"; the real server (`lb-server/src/routes/hours.rs`,
// `ops/hours.rs`) is the truth.

import { ApiError } from '../errors';
import type { CompanyId, HoursExchangeSettings, HoursPullReport, HoursPullStatus, IntegrationTokenInfo, MintedIntegrationToken, NewIntegrationToken } from '../types';

/** The LibreHours the demo company is paired with. */
export const FIXTURE_HOURS_INSTANCE = 'lh-5e1d2c9a-3b7f-4f0e-9a61-2d4c8b7e0f13';

const MAX_LIVE = 5;
const MAX_NAME = 100;

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `lbi_${b64}`;
}

export class FixtureHours {
  private settings: HoursExchangeSettings;
  private tokens: Array<IntegrationTokenInfo & { revoked?: boolean }> = [];
  private status: HoursPullStatus = { last_attempt_at: null, last_ok_at: null, last_error: null, last_report: null };
  private listsSent = false;

  constructor(
    private co: CompanyId,
    private userId: string,
  ) {
    // The demo is already paired and pushing, with the token LibreHours uses.
    this.settings = { enabled: true, mode: 'push', hours_instance: FIXTURE_HOURS_INSTANCE, hours_url: null, key_ref: null, allow_job_create: false };
    this.tokens.push({
      id: '7d0c3a52-1f4e-4b8a-9c2d-6e5f4a3b2c10',
      company_id: co,
      scope: 'hours',
      name: 'LibreHours at time.juniperhill.example',
      created_by: userId,
      created_at: minutesAgo(60 * 24 * 21),
      expires_at: null,
      last_used_at: minutesAgo(3),
      last_used_ip: '192.168.1.40',
    });
  }

  get(): HoursExchangeSettings {
    return structuredClone(this.settings);
  }

  put(next: HoursExchangeSettings): HoursExchangeSettings {
    const own = `secret:hours.${this.co}.`;
    if (next.key_ref && !next.key_ref.startsWith(own)) {
      throw new ApiError(400, 'invalid', `LibreHours' key must be one of this company's secrets (${own}…)`);
    }
    if (next.hours_url) {
      let ok = false;
      try {
        const u = new URL(next.hours_url);
        ok = (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
      } catch {
        ok = false;
      }
      if (!ok) throw new ApiError(400, 'invalid', "LibreHours' address must be an http(s) URL");
    }
    const instance = next.hours_instance?.trim() || null;
    this.settings = { ...structuredClone(next), hours_instance: instance };
    this.listsSent = false;
    return this.get();
  }

  putKey(key: string): HoursExchangeSettings {
    const k = key.trim();
    if (k.length < 20 || /\s/.test(k)) {
      throw new ApiError(400, 'invalid', "that doesn't look like a LibreHours key; copy it whole from LibreHours' Accounting page");
    }
    this.settings.key_ref = `secret:hours.${this.co}.key`;
    return this.get();
  }

  pullStatus(): HoursPullStatus {
    return structuredClone(this.status);
  }

  /** One pull, as `ops::hours::pull_once` does it: refuse what isn't ready, otherwise "talk" and record the outcome. */
  fetchNow(): HoursPullReport {
    const now = new Date().toISOString();
    const s = this.settings;
    let problem: string | null = null;
    if (!s.enabled) problem = 'the LibreHours exchange is off';
    else if (s.mode === 'push') problem = "this company takes pushes from LibreHours; it doesn't ask";
    else if (!s.hours_url) problem = "LibreHours' address isn't set";
    else if (!s.key_ref) problem = "LibreHours' key isn't saved";
    // A pretend address that can't be reached, so the demo can show a failure.
    else if (/unreachable|invalid$/i.test(new URL(s.hours_url).hostname)) problem = `hello: error sending request for url (${s.hours_url.replace(/\/$/, '')}/api/exchange/v1/hello)`;
    this.status.last_attempt_at = now;
    if (problem) {
      this.status.last_error = problem;
      throw new ApiError(502, 'librehours', problem);
    }
    if (!s.hours_instance) this.settings.hours_instance = FIXTURE_HOURS_INSTANCE;
    const report: HoursPullReport = { hours_instance: this.settings.hours_instance!, records: 3, refused: 1, conflicts: 0, jobs: 0, books_changes: 1, sent_lists: !this.listsSent };
    this.listsSent = true;
    this.status = { last_attempt_at: now, last_ok_at: now, last_error: null, last_report: report };
    return structuredClone(report);
  }

  private live(): Array<IntegrationTokenInfo & { revoked?: boolean }> {
    const now = Date.now();
    return this.tokens.filter((t) => !t.revoked && (!t.expires_at || new Date(t.expires_at).getTime() > now));
  }

  listTokens(): IntegrationTokenInfo[] {
    return this.live().map(({ revoked: _r, ...t }) => structuredClone(t));
  }

  mintToken(body: NewIntegrationToken): MintedIntegrationToken {
    if (body.scope !== 'hours') throw new ApiError(400, 'invalid', `unknown scope ${String(body.scope)}`);
    // eslint-disable-next-line no-control-regex
    const name = body.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME);
    if (!name) throw new ApiError(400, 'invalid', "give the token a name, so you'll know what it's for");
    if (body.ttl_days === 0) throw new ApiError(400, 'invalid', "a token's lifetime is at least one day");
    const live = this.live().length;
    if (live >= MAX_LIVE) throw new ApiError(409, 'conflict', `this company already has ${live} tokens for this; revoke one you no longer use first`);
    const created = new Date();
    const info: IntegrationTokenInfo = {
      id: crypto.randomUUID(),
      company_id: this.co,
      scope: 'hours',
      name,
      created_by: this.userId,
      created_at: created.toISOString(),
      expires_at: body.ttl_days ? new Date(created.getTime() + body.ttl_days * 86_400_000).toISOString() : null,
      last_used_at: null,
      last_used_ip: null,
    };
    this.tokens.push(info);
    return { token: randomToken(), info: structuredClone(info) };
  }

  revokeToken(id: string) {
    const t = this.live().find((x) => x.id === id);
    if (!t) throw new ApiError(404, 'not_found', 'no such integration token');
    t.revoked = true;
  }
}
