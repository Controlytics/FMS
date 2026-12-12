/**
 * DB-10 (security audit 2026-12-10; operator 2026-12-12 "Yes, build it"): the passwords FMS keeps for the
 * systems it talks to are stored SCRAMBLED in `system_config`, never as plain text. Before this, the e-mail
 * password, the OAuth2 client secret and tokens, the SMS provider secrets and gateway header values and the
 * directory (LDAP) bind password sat in the database as typed, and every backup carried them (DB-01).
 *
 * - AES-256-GCM (Node's crypto, no extra package). The 32-byte key is DERIVED (HKDF-SHA256) from
 *   `CONFIG_SECRET_KEY` in digilog.env: Setup creates it, an upgrade adds it when missing and never changes it
 *   (scripts/config-secret-key.ps1), and production refuses to start without it (`configSecretKeyProblem`,
 *   app.ts). The key is not in the database, so a database copy or a backup alone does not give the passwords.
 * - A stored value is `enc:v1:` + base64url(iv(12) | tag(16) | ciphertext). A fresh random iv for every seal.
 *   The settings row and field (`notification-email.password`) are bound in as additional data, so a value
 *   moved into another field (say the directory password into the e-mail password, which FMS would then send
 *   to the mail server) does not open.
 * - ONE storage boundary: every write of the three rows passes its value through `sealConfigSecrets`, every
 *   read that needs a password through `openConfigSecrets` (`lib/__tests__/config-secrets-boundary.test.ts`
 *   holds the exact list of places). Sealing is idempotent: a value already sealed is kept as it is, so a
 *   settings page that sends a masked field back (the route copies the stored value in) never seals twice.
 * - A value that does not open (a backup restored on another server, which has another key) counts as EMPTY
 *   everywhere: the page shows the field empty, not ****, the sender has no password, and the Super Admin
 *   dashboard names what to type again (`unreadableConfigSecrets`, GET /api/system-health/config-secrets).
 * - Plain values (an older install, a restore of an older backup) are scrambled at API start and after every
 *   restore (`scrambleStoredSecrets`), the data first and one CONFIG_SECRETS_SCRAMBLED audit row last, in one
 *   transaction, only when there was something to scramble. The row names the fields, never a value.
 * - Without a key (development) nothing is scrambled: values are written and read as typed, as before, and
 *   the API warns at start. A value starting with `enc:v1:` typed by hand would be taken as sealed.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { prisma } from './prisma.js';
import { auditLog } from './audit.js';
import { getLogger } from './logger.js';
import { isPublishedExampleSecret } from './example-secrets.js';

const secretsLog = getLogger('config-secrets', 'security');

export const SEALED_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretConfigKey = 'notification-email' | 'notification-sms' | 'ldap';

interface SecretField {
  /** The field in the stored JSON object. */
  name: string;
  /** What the Super Admin types again, and where, when it cannot be read. */
  label: string;
  /** The short-lived OAuth2 access token renews itself from the refresh token: never named on the dashboard. */
  renewsItself?: boolean;
}
interface SecretConfigDef {
  page: string;
  fields: readonly SecretField[];
  /** Fields that hold an object whose every VALUE is a secret (the SMS gateway's headers). */
  maps: readonly SecretField[];
}

/**
 * Every secret, per settings row. The GET routes mask exactly these (a test holds the masked set and this list
 * equal); add a secret field here first.
 */
export const CONFIG_SECRET_FIELDS: Readonly<Record<SecretConfigKey, SecretConfigDef>> = {
  'notification-email': {
    page: 'Notification Settings, E-mail',
    fields: [
      { name: 'password', label: 'E-mail (SMTP) password' },
      { name: 'clientSecret', label: 'E-mail OAuth2 client secret' },
      { name: 'refreshToken', label: 'E-mail OAuth2 mailbox connection (connect the mailbox again)' },
      { name: 'accessToken', label: 'E-mail OAuth2 access token', renewsItself: true },
    ],
    maps: [],
  },
  'notification-sms': {
    page: 'Notification Settings, SMS',
    fields: [
      { name: 'twilioAuthToken', label: 'SMS Twilio auth token' },
      { name: 'vonageApiSecret', label: 'SMS Vonage API secret' },
    ],
    maps: [{ name: 'httpGatewayHeaders', label: 'SMS gateway header' }],
  },
  ldap: {
    page: 'Directory (LDAP)',
    fields: [{ name: 'bindPassword', label: 'Directory (LDAP) bind password' }],
    maps: [],
  },
};

export const SECRET_CONFIG_KEYS = Object.keys(CONFIG_SECRET_FIELDS) as SecretConfigKey[];

export function isSecretConfigKey(key: string): key is SecretConfigKey {
  return Object.prototype.hasOwnProperty.call(CONFIG_SECRET_FIELDS, key);
}

/**
 * Why CONFIG_SECRET_KEY cannot protect the stored passwords, or null when it can. Production refuses to start
 * on any of these (app.ts); the Deployment Check reports the same.
 */
export function configSecretKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const key = (env.CONFIG_SECRET_KEY ?? '').trim();
  if (!key) return 'CONFIG_SECRET_KEY is not set: the e-mail, SMS and directory passwords would be stored in the database as typed.';
  if (key.length < 32) return 'CONFIG_SECRET_KEY is shorter than 32 characters.';
  if (isPublishedExampleSecret(key)) return 'CONFIG_SECRET_KEY is an example value published in the FMS repository.';
  return null;
}

let derived: { raw: string; key: Buffer } | null = null;

/** The AES key, derived from CONFIG_SECRET_KEY (read at every call, so a test can set it), or null without one. */
function aesKey(): Buffer | null {
  const raw = (process.env.CONFIG_SECRET_KEY ?? '').trim();
  if (!raw) return null;
  if (derived?.raw !== raw) {
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'utf8'), Buffer.from('digilog-config-secrets', 'utf8'), Buffer.from('aes-256-gcm v1', 'utf8'), 32));
    derived = { raw, key };
  }
  return derived.key;
}

/** True when the API can scramble (a CONFIG_SECRET_KEY is set). */
export function configSecretsKeyed(): boolean {
  return aesKey() !== null;
}

export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(SEALED_PREFIX);
}

const aad = (configKey: string, path: string) => Buffer.from(`${configKey}.${path}`, 'utf8');

/** Seal one value. Not a non-empty string, already sealed, or no key: returned as it is. */
export function sealSecretValue(configKey: SecretConfigKey, path: string, value: unknown): unknown {
  if (typeof value !== 'string' || value === '' || isSealed(value)) return value;
  const key = aesKey();
  if (!key) return value;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(configKey, path));
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return SEALED_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

const warnedUnreadable = new Set<string>();

/**
 * Open one value. A plain value is returned as it is (an older row, or development without a key). A sealed
 * value that does not open with this server's key returns '' and `unreadable: true`; it is logged once per
 * field, by name only.
 */
export function openSecretValue(configKey: SecretConfigKey, path: string, stored: unknown): { value: unknown; unreadable: boolean } {
  if (!isSealed(stored)) return { value: stored, unreadable: false };
  const key = aesKey();
  try {
    if (!key) throw new Error('no CONFIG_SECRET_KEY');
    const buf = Buffer.from(stored.slice(SEALED_PREFIX.length), 'base64url');
    if (buf.length < IV_BYTES + TAG_BYTES) throw new Error('too short');
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, IV_BYTES));
    decipher.setAAD(aad(configKey, path));
    decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    return { value: plain, unreadable: false };
  } catch {
    const field = `${configKey}.${path}`;
    if (!warnedUnreadable.has(field)) {
      warnedUnreadable.add(field);
      secretsLog.warn(
        { field, keyed: key !== null },
        'A stored password cannot be read with this server\'s CONFIG_SECRET_KEY (a backup from another server?). It counts as empty until it is typed again.',
      );
    }
    return { value: '', unreadable: true };
  }
}

type ConfigObject = Record<string, unknown>;

/** Every secret position in a stored value: [path, value, field definition, map name or null]. */
function secretEntries(configKey: SecretConfigKey, value: ConfigObject): Array<{ path: string; stored: unknown; field: SecretField; header?: string }> {
  const def = CONFIG_SECRET_FIELDS[configKey];
  const out: Array<{ path: string; stored: unknown; field: SecretField; header?: string }> = [];
  for (const field of def.fields) {
    if (Object.prototype.hasOwnProperty.call(value, field.name)) out.push({ path: field.name, stored: value[field.name], field });
  }
  for (const field of def.maps) {
    const map = value[field.name];
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      for (const [header, stored] of Object.entries(map as ConfigObject)) out.push({ path: `${field.name}.${header}`, stored, field, header });
    }
  }
  return out;
}

function withEntries(configKey: SecretConfigKey, value: ConfigObject, map: (path: string, stored: unknown) => unknown): ConfigObject {
  const copy: ConfigObject = { ...value };
  const def = CONFIG_SECRET_FIELDS[configKey];
  for (const field of def.fields) {
    if (Object.prototype.hasOwnProperty.call(copy, field.name)) copy[field.name] = map(field.name, copy[field.name]);
  }
  for (const field of def.maps) {
    const m = copy[field.name];
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      copy[field.name] = Object.fromEntries(Object.entries(m as ConfigObject).map(([k, v]) => [k, map(`${field.name}.${k}`, v)]));
    }
  }
  return copy;
}

/** The value to WRITE: every secret field sealed (an already sealed one kept). A copy; the input is unchanged. */
export function sealConfigSecrets<T extends object>(configKey: SecretConfigKey, value: T): T {
  if (!value || typeof value !== 'object') return value;
  return withEntries(configKey, value as ConfigObject, (path, v) => sealSecretValue(configKey, path, v)) as T;
}

/** The value to USE: every secret opened (an unreadable one = ''), and the paths that did not open. A copy. */
export function openConfigSecrets<T extends object>(configKey: SecretConfigKey, value: T): { value: T; unreadable: string[] } {
  if (!value || typeof value !== 'object') return { value, unreadable: [] };
  const unreadable: string[] = [];
  const opened = withEntries(configKey, value as ConfigObject, (path, v) => {
    const r = openSecretValue(configKey, path, v);
    if (r.unreadable) unreadable.push(path);
    return r.value;
  });
  return { value: opened as T, unreadable };
}

/**
 * The value a settings page READS: a secret that is set shows `mask`; one that cannot be read shows '' (so the
 * page asks for it, and its form does not send the mask back over it); an empty one stays as it is.
 */
export function maskConfigSecrets<T extends object>(configKey: SecretConfigKey, value: T, mask: string): T {
  if (!value || typeof value !== 'object') return value;
  return withEntries(configKey, value as ConfigObject, (path, v) => {
    if (v === '' || v === null || v === undefined || v === false) return v;
    return openSecretValue(configKey, path, v).unreadable ? '' : mask;
  }) as T;
}

/** The secret paths stored as plain text (non-empty, not sealed). */
export function plainSecretPaths(configKey: SecretConfigKey, value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return secretEntries(configKey, value as ConfigObject)
    .filter((e) => typeof e.stored === 'string' && e.stored !== '' && !isSealed(e.stored))
    .map((e) => e.path);
}

export type ScrambleResult =
  | { status: 'no-key'; plain: Array<{ configKey: SecretConfigKey; fields: string[] }> }
  | { status: 'done'; scrambled: Array<{ configKey: SecretConfigKey; fields: string[] }> };

/**
 * Scramble every plain secret in the three rows: at API start and after a restore. One transaction: the rows
 * locked, the scrambled values written, and one CONFIG_SECRETS_SCRAMBLED audit row LAST, only when there was
 * something to scramble (a second run writes nothing). Without a key it changes nothing and reports what is
 * plain, for the start-up warning.
 */
export async function scrambleStoredSecrets(trigger: 'start-up' | 'restore' = 'start-up'): Promise<ScrambleResult> {
  if (!configSecretsKeyed()) {
    const rows = await prisma.systemConfig.findMany({ where: { configKey: { in: SECRET_CONFIG_KEYS } }, select: { configKey: true, configValue: true } });
    const plain = rows
      .map((r) => ({ configKey: r.configKey as SecretConfigKey, fields: plainSecretPaths(r.configKey as SecretConfigKey, r.configValue) }))
      .filter((r) => r.fields.length > 0);
    if (plain.length > 0) {
      secretsLog.warn({ plain }, 'CONFIG_SECRET_KEY is not set: these stored passwords stay as typed (refused in production).');
    }
    return { status: 'no-key', plain };
  }
  const scrambled: Array<{ configKey: SecretConfigKey; fields: string[] }> = [];
  await prisma.$transaction(async (tx) => {
    // Locked in a fixed order, as the settings saves lock them (one row each), before the audit chain.
    const rows = await tx.$queryRaw<Array<{ config_key: string; config_value: unknown }>>`
      SELECT config_key, config_value FROM system_config
      WHERE config_key IN ('ldap', 'notification-email', 'notification-sms')
      ORDER BY config_key FOR UPDATE`;
    for (const row of rows) {
      const configKey = row.config_key as SecretConfigKey;
      const fields = plainSecretPaths(configKey, row.config_value);
      if (fields.length === 0) continue;
      await tx.systemConfig.update({
        where: { configKey },
        data: { configValue: sealConfigSecrets(configKey, row.config_value as ConfigObject) as never },
      });
      scrambled.push({ configKey, fields });
    }
    if (scrambled.length > 0) {
      await auditLog({
        userId: 'system', userRole: 'SYSTEM',
        action: 'CONFIG_SECRETS_SCRAMBLED',
        targetType: 'system_config', targetId: scrambled.map((s) => s.configKey).join(','),
        afterValue: { trigger, settings: scrambled },
        reason: 'Stored passwords of the e-mail, SMS and directory settings scrambled with this server\'s key (DB-10).',
      }, tx);
    }
  });
  if (scrambled.length > 0) secretsLog.info({ trigger, scrambled }, 'Stored passwords scrambled');
  return { status: 'done', scrambled };
}

export interface UnreadableSecret { configKey: SecretConfigKey; field: string; label: string; page: string }

/**
 * The stored passwords this server cannot read (for the Super Admin dashboard): sealed with another key, or
 * sealed while this server has none. The OAuth2 access token is left out: it renews from the refresh token.
 */
export async function unreadableConfigSecrets(): Promise<{ keyed: boolean; unreadable: UnreadableSecret[] }> {
  const rows = await prisma.systemConfig.findMany({ where: { configKey: { in: SECRET_CONFIG_KEYS } }, select: { configKey: true, configValue: true } });
  const unreadable: UnreadableSecret[] = [];
  for (const row of rows.sort((a, b) => SECRET_CONFIG_KEYS.indexOf(a.configKey as SecretConfigKey) - SECRET_CONFIG_KEYS.indexOf(b.configKey as SecretConfigKey))) {
    const configKey = row.configKey as SecretConfigKey;
    if (!row.configValue || typeof row.configValue !== 'object') continue;
    for (const e of secretEntries(configKey, row.configValue as ConfigObject)) {
      if (e.field.renewsItself || !isSealed(e.stored)) continue;
      if (openSecretValue(configKey, e.path, e.stored).unreadable) {
        unreadable.push({
          configKey, field: e.path,
          label: e.header !== undefined ? `${e.field.label} "${e.header}"` : e.field.label,
          page: CONFIG_SECRET_FIELDS[configKey].page,
        });
      }
    }
  }
  return { keyed: configSecretsKeyed(), unreadable };
}
