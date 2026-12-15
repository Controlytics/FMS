import { describe, it, expect } from 'vitest';
import { loosenedTlsChecks, TLS_CHECK_PAGES } from '../tls-check-status.js';

/**
 * S10 (DECISIONS #76): the warning uses the connections' own rule. A check is off only when it is stored `false`
 * (`?? true` in email-channel.ts and ldap.service.ts); StartTLS matters only on an ldap:// address.
 */
describe('loosenedTlsChecks', () => {
  it('nothing stored, or the checks stored on: nothing to report', () => {
    expect(loosenedTlsChecks(null, null)).toEqual([]);
    expect(loosenedTlsChecks({}, {})).toEqual([]);
    expect(loosenedTlsChecks({ tlsRejectUnauthorized: true }, { tlsRejectUnauthorized: true, startTls: true, serverUrl: 'ldap://dc1' })).toEqual([]);
  });

  it('only a stored false is off: a string, 0 or null is not what the connections read as off', () => {
    for (const v of ['false', 0, null, undefined, '']) {
      expect(loosenedTlsChecks({ tlsRejectUnauthorized: v }, { tlsRejectUnauthorized: v, startTls: v, serverUrl: 'ldap://dc1' })).toEqual([]);
    }
  });

  it('names the e-mail certificate check, the directory certificate check and StartTLS, each with its page', () => {
    expect(loosenedTlsChecks({ tlsRejectUnauthorized: false }, { tlsRejectUnauthorized: false, startTls: false, serverUrl: 'ldap://dc1:389' })).toEqual([
      { key: 'email-certificate', label: 'E-mail (SMTP) server: its certificate is not checked', page: TLS_CHECK_PAGES.email },
      { key: 'ldap-certificate', label: 'Directory (LDAP) server: its certificate is not checked', page: TLS_CHECK_PAGES.ldap },
      { key: 'ldap-starttls', label: 'Directory (LDAP) server: the connection is not encrypted (StartTLS off)', page: TLS_CHECK_PAGES.ldap },
    ]);
  });

  it('StartTLS off counts only on ldap:// (any case); ldaps:// and no address do not', () => {
    expect(loosenedTlsChecks(null, { startTls: false, serverUrl: 'LDAP://DC1' }).map((o) => o.key)).toEqual(['ldap-starttls']);
    expect(loosenedTlsChecks(null, { startTls: false, serverUrl: 'ldaps://dc1:636' })).toEqual([]);
    expect(loosenedTlsChecks(null, { startTls: false, serverUrl: '' })).toEqual([]);
    expect(loosenedTlsChecks(null, { startTls: false })).toEqual([]);
  });
});
