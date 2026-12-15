/**
 * S10 (security audit 2026-12-10; operator 2026-12-14: "Keep switch + warning", DECISIONS #76).
 *
 * The Super Admin may switch off the certificate check of the e-mail (SMTP) server and of the directory (LDAP)
 * server, and StartTLS on an ldap:// address: for an internal server whose certificate cannot be checked. While one
 * is off, anyone on the network could pretend to be that server and read its password. The switches stay; this
 * names every one that is off, so the Super Admin dashboard can say so for as long as it is.
 *
 * The SAME rule the connections use: a check is off only when it is stored `false` (`?? true` in
 * email-channel.ts and ldap.service.ts clientOptions); absent = on. Pure: the caller passes the settings it read
 * through the existing readers (config-secrets-boundary.test.ts: no new reader of those rows). Names only, never a
 * value.
 */

export interface LoosenedTlsCheck {
  /** Stable id of the switch. */
  key: 'email-certificate' | 'ldap-certificate' | 'ldap-starttls';
  /** What is off, in plain words. */
  label: string;
  /** The page where it is switched on again. */
  page: string;
}

export const TLS_CHECK_PAGES = {
  email: 'Notification Settings, E-mail',
  ldap: 'LDAP / Active Directory',
} as const;

interface EmailTls { tlsRejectUnauthorized?: unknown }
interface LdapTls { tlsRejectUnauthorized?: unknown; startTls?: unknown; serverUrl?: unknown }

export function loosenedTlsChecks(email: EmailTls | null | undefined, ldap: LdapTls | null | undefined): LoosenedTlsCheck[] {
  const off: LoosenedTlsCheck[] = [];
  if (email?.tlsRejectUnauthorized === false) {
    off.push({ key: 'email-certificate', label: "E-mail (SMTP) server: its certificate is not checked", page: TLS_CHECK_PAGES.email });
  }
  if (ldap?.tlsRejectUnauthorized === false) {
    off.push({ key: 'ldap-certificate', label: "Directory (LDAP) server: its certificate is not checked", page: TLS_CHECK_PAGES.ldap });
  }
  // StartTLS matters only on ldap:// (ldaps:// is TLS from the first byte). Off = the bind password in clear.
  const url = typeof ldap?.serverUrl === 'string' ? ldap.serverUrl.trim().toLowerCase() : '';
  if (ldap?.startTls === false && url.startsWith('ldap://')) {
    off.push({ key: 'ldap-starttls', label: 'Directory (LDAP) server: the connection is not encrypted (StartTLS off)', page: TLS_CHECK_PAGES.ldap });
  }
  return off;
}
