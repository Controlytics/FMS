import { prisma } from './prisma.js';
import { userIdConfigSchema, USERNAME_MAX_LENGTH } from '@digilog/shared';
import { testAdminRegex, adminPatternProblem, USER_ID_PATTERN_TIMEOUT_MS } from './admin-regex.js';
import { getLogger } from './logger.js';

const log = getLogger('user-id-validator', 'security');

/** The configured custom pattern exactly as it is run: anchored at both ends. */
export function userIdPatternSource(customPattern: string): string {
  return `^${customPattern}$`;
}

export const USER_ID_PATTERN_TOO_SLOW =
  'The configured User ID pattern takes too long to check. Ask an administrator to simplify it.';

/**
 * INJ-07 (security audit 2026-12-10): checked when the pattern is SAVED (PUT
 * /api/config/user-id, before the signature), with the run-time test on probe
 * texts of the longest User ID. 'invalid' | 'timeout' | null.
 */
export function userIdPatternProblem(customPattern: string): 'invalid' | 'timeout' | null {
  return adminPatternProblem(userIdPatternSource(customPattern), USERNAME_MAX_LENGTH, USER_ID_PATTERN_TIMEOUT_MS);
}

export async function validateUserId(userId: string): Promise<{ valid: boolean; errors: string[] }> {
  // INJ-07: no User ID is longer than this (createUserSchema). A longer text is
  // refused before any configured pattern runs on it, whatever the format.
  if (userId.length > USERNAME_MAX_LENGTH) {
    return { valid: false, errors: [`User ID must be at most ${USERNAME_MAX_LENGTH} characters`] };
  }
  const config = await prisma.systemConfig.findUnique({ where: { configKey: 'user-id' } });
  const settings = userIdConfigSchema.safeParse(config?.configValue ?? {});
  const cfg = settings.success ? settings.data : userIdConfigSchema.parse({});

  const errors: string[] = [];
  const isPrefixFormat = cfg.format.startsWith('PREFIX_');
  const isCustomPattern = cfg.format === 'CUSTOM_PATTERN';

  // For CUSTOM_PATTERN, the regex is the sole validator — skip length/prefix/case checks
  if (isCustomPattern) {
    if (cfg.customPattern) {
      // INJ-07: an administrator's pattern runs with a time limit (lib/admin-regex.ts).
      const result = testAdminRegex(userIdPatternSource(cfg.customPattern), userId, USER_ID_PATTERN_TIMEOUT_MS);
      if (result === 'invalid') {
        errors.push('Invalid custom pattern configured');
      } else if (result === 'timeout') {
        log.warn({ setting: 'user-id.customPattern', patternLength: cfg.customPattern.length, inputLength: userId.length, limitMs: USER_ID_PATTERN_TIMEOUT_MS },
          'User ID custom pattern ran past its time limit and was stopped; simplify the pattern on Config > User ID');
        errors.push(USER_ID_PATTERN_TOO_SLOW);
      } else if (result === 'no-match') {
        errors.push(cfg.customPatternDescription || 'User ID does not match required pattern');
      }
    } else {
      errors.push('No custom pattern has been configured');
    }
    return { valid: errors.length === 0, errors };
  }

  const prefix = isPrefixFormat && cfg.prefix ? `${cfg.prefix}${cfg.prefixSeparator}` : '';
  const expectedLength = cfg.length;

  // Check length
  if (userId.length !== expectedLength) {
    errors.push(`User ID must be exactly ${expectedLength} characters`);
  }

  // Check prefix (only for PREFIX_* formats)
  if (isPrefixFormat && prefix && !userId.startsWith(prefix)) {
    errors.push(`User ID must start with "${prefix}"`);
  }

  // Get the part after prefix
  const mainPart = prefix ? userId.slice(prefix.length) : userId;

  // Check format
  switch (cfg.format) {
    case 'NUMBERS_ONLY':
      if (!/^\d+$/.test(userId)) {
        errors.push('User ID must contain only numbers');
      }
      break;
    case 'LETTERS_ONLY':
      if (!/^[a-zA-Z]+$/.test(userId)) {
        errors.push('User ID must contain only letters');
      }
      break;
    case 'LETTERS_NUMBERS':
      if (!/^[a-zA-Z0-9]+$/.test(userId)) {
        errors.push('User ID must contain only letters and numbers');
      }
      break;
    case 'PREFIX_NUMBERS':
      if (!/^\d+$/.test(mainPart)) {
        errors.push('User ID must have numbers after prefix');
      }
      break;
    case 'PREFIX_LETTERS':
      if (!/^[a-zA-Z]+$/.test(mainPart)) {
        errors.push('User ID must have letters after prefix');
      }
      break;
    case 'PREFIX_LETTERS_NUMBERS':
      if (!/^[a-zA-Z0-9]+$/.test(mainPart)) {
        errors.push('User ID must have letters and numbers after prefix');
      }
      break;
  }

  // Check letter case
  if (cfg.letterCase === 'UPPERCASE' && userId !== userId.toUpperCase()) {
    errors.push('User ID must be uppercase');
  } else if (cfg.letterCase === 'LOWERCASE' && userId !== userId.toLowerCase()) {
    errors.push('User ID must be lowercase');
  }

  return { valid: errors.length === 0, errors };
}
