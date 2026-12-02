/**
 * lib/database-url.ts (F-03, 2026-12-02): the time limits the API's own
 * connections carry, and the URLs they travel in. Pure - no database. That the
 * database really applies them is proven in query-timeouts.db.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_QUERY_TIMEOUTS, resolveQueryTimeouts, timeoutStartupOptions, setUrlParams, getUrlParam,
  appDatabaseUrl, healthDatabaseUrl,
} from '../database-url.js';

const URL_ = 'postgresql://digi:s3cr%40t&x@db.local:5433/dfms?schema=public';

describe('resolveQueryTimeouts', () => {
  it('defaults to statement 30 s, lock 6 s (above Prisma\'s 5 s transaction limit), idle-in-transaction 60 s', () => {
    expect(resolveQueryTimeouts({})).toEqual({ timeouts: { statementMs: 30_000, lockMs: 6_000, idleInTransactionMs: 60_000 }, ignored: [] });
    expect(DEFAULT_QUERY_TIMEOUTS.lockMs).toBeGreaterThan(5_000);
  });

  it.each(['off', 'OFF', 'false', '0', ' off '])('DB_QUERY_TIMEOUTS=%s turns every limit off (scripts, the test suite)', (v) => {
    expect(resolveQueryTimeouts({ DB_QUERY_TIMEOUTS: v, DB_STATEMENT_TIMEOUT_MS: '1000' }).timeouts)
      .toEqual({ statementMs: 0, lockMs: 0, idleInTransactionMs: 0 });
  });

  it('each limit can be set on its own; 0 turns that one off', () => {
    expect(resolveQueryTimeouts({ DB_STATEMENT_TIMEOUT_MS: '45000', DB_LOCK_TIMEOUT_MS: '0', DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '' }))
      .toEqual({ timeouts: { statementMs: 45_000, lockMs: 0, idleInTransactionMs: 60_000 }, ignored: [] });
  });

  it('a value that is not a whole number >= 0 keeps the default and is reported, never guessed at', () => {
    const r = resolveQueryTimeouts({ DB_STATEMENT_TIMEOUT_MS: '30s', DB_LOCK_TIMEOUT_MS: '-1', DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '1.5' });
    expect(r.timeouts).toEqual(DEFAULT_QUERY_TIMEOUTS);
    expect(r.ignored).toEqual(['DB_STATEMENT_TIMEOUT_MS=30s', 'DB_LOCK_TIMEOUT_MS=-1', 'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS=1.5']);
  });
});

describe('timeoutStartupOptions', () => {
  it('one -c per limit that is on, nothing for one that is off', () => {
    expect(timeoutStartupOptions(DEFAULT_QUERY_TIMEOUTS))
      .toBe('-c statement_timeout=30000 -c lock_timeout=6000 -c idle_in_transaction_session_timeout=60000');
    expect(timeoutStartupOptions({ statementMs: 0, lockMs: 200, idleInTransactionMs: 0 })).toBe('-c lock_timeout=200');
    expect(timeoutStartupOptions({ statementMs: 0, lockMs: 0, idleInTransactionMs: 0 })).toBe('');
  });
});

describe('setUrlParams / getUrlParam', () => {
  it('replaces a parameter of the same name, appends new ones, and never re-encodes the credentials', () => {
    const out = setUrlParams(`${URL_}&connection_limit=5`, { connection_limit: '1', pool_timeout: '2' });
    expect(out).toBe('postgresql://digi:s3cr%40t&x@db.local:5433/dfms?schema=public&connection_limit=1&pool_timeout=2');
  });

  it('starts a query string when there is none, and drops one left empty', () => {
    expect(setUrlParams('postgresql://u@h/db', { a: 'b c' })).toBe('postgresql://u@h/db?a=b%20c');
    expect(setUrlParams('postgresql://u@h/db?a=1', { a: null })).toBe('postgresql://u@h/db');
  });

  it('drops a fragment (a postgres URL has none) rather than letting it into a parameter value', () => {
    expect(setUrlParams('postgresql://u@h/db?x=1#frag', { y: '2' })).toBe('postgresql://u@h/db?x=1&y=2');
  });

  it('reads a value the way Prisma does (percent and + decoding), case-insensitively', () => {
    expect(getUrlParam('postgresql://u@h/db?Options=-c+a%3D1', 'options')).toBe('-c a=1');
    expect(getUrlParam('postgresql://u@h/db?x=1', 'options')).toBeUndefined();
    expect(getUrlParam('postgresql://u@h/db', 'options')).toBeUndefined();
  });

  it('a malformed escape is kept as written rather than throwing', () => {
    expect(getUrlParam('postgresql://u@h/db?options=%E0%A4%A', 'options')).toBe('%E0%A4%A');
  });
});

describe('appDatabaseUrl (the API client)', () => {
  it('adds the limits as Postgres startup options, URL-encoded', () => {
    const out = appDatabaseUrl(URL_, DEFAULT_QUERY_TIMEOUTS);
    expect(out.startsWith(`${URL_}&options=`)).toBe(true);
    expect(getUrlParam(out, 'options')).toBe('-c statement_timeout=30000 -c lock_timeout=6000 -c idle_in_transaction_session_timeout=60000');
    expect(out).not.toMatch(/options=[^&]* /); // no raw spaces
  });

  it('keeps an operator\'s own options AFTER ours, so theirs win', () => {
    const out = appDatabaseUrl(`${URL_}&options=-c%20statement_timeout%3D90000`, { statementMs: 30_000, lockMs: 0, idleInTransactionMs: 0 });
    expect(getUrlParam(out, 'options')).toBe('-c statement_timeout=30000 -c statement_timeout=90000');
    expect(out.match(/options=/g)).toHaveLength(1);
  });

  it('with every limit off the URL is returned untouched', () => {
    expect(appDatabaseUrl(URL_, { statementMs: 0, lockMs: 0, idleInTransactionMs: 0 })).toBe(URL_);
  });
});

describe('healthDatabaseUrl (the /api/health probe)', () => {
  it('one connection, 2 s pool and connect timeouts, a 2 s statement limit - overriding the installed pool size', () => {
    const out = healthDatabaseUrl(`${URL_}&connection_limit=10&pool_timeout=5`);
    expect(getUrlParam(out, 'connection_limit')).toBe('1');
    expect(getUrlParam(out, 'pool_timeout')).toBe('2');
    expect(getUrlParam(out, 'connect_timeout')).toBe('2');
    expect(getUrlParam(out, 'options')).toBe('-c statement_timeout=2000');
    expect(out.match(/connection_limit=/g)).toHaveLength(1);
    expect(out).toContain('s3cr%40t&x@db.local');
  });

  it('puts its own limit LAST, so nothing in DATABASE_URL can lift it', () => {
    const out = healthDatabaseUrl(`${URL_}&options=-c%20statement_timeout%3D0`);
    expect(getUrlParam(out, 'options')).toBe('-c statement_timeout=0 -c statement_timeout=2000');
  });
});
