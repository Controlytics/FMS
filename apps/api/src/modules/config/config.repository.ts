import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

/**
 * Every write (and getSystemConfig, read inside a read-modify-write) takes an
 * optional trailing `db`: the caller's transaction, so the change commits with
 * its audit row (2026-12-03). Omitted = the shared client, exactly as before.
 */
type Db = Prisma.TransactionClient;

export const configRepository = {
  async getSystemConfig(key: string, db: Db = prisma) {
    return db.systemConfig.findUnique({ where: { configKey: key } });
  },

  async upsertSystemConfig(key: string, value: any, configType: string, requiresReauth: boolean, updatedBy: string, db: Db = prisma) {
    return db.systemConfig.upsert({
      where: { configKey: key },
      create: { configKey: key, configValue: value, configType, requiresReauth, updatedBy },
      update: { configValue: value, updatedAt: new Date(), updatedBy },
    });
  },

  // Role Configuration
  async findAllRoleConfigs() {
    return prisma.roleConfig.findMany({ orderBy: { role: 'asc' } });
  },

  async findRoleConfig(role: string) {
    return prisma.roleConfig.findUnique({ where: { role: role as any } });
  },

  async upsertRoleConfig(role: string, data: { sidebarItems?: string[]; homeWidgets?: string[]; permissions?: Record<string, boolean> }, existing: any, updatedBy: string, db: Db = prisma) {
    // Build update object — only include fields that are explicitly provided,
    // otherwise preserve existing values (supports partial saves from different tabs)
    const updateData: Record<string, any> = { updatedAt: new Date(), updatedBy };
    if (data.sidebarItems !== undefined) updateData.sidebarItems = data.sidebarItems;
    if (data.homeWidgets !== undefined) updateData.homeWidgets = data.homeWidgets;
    if (data.permissions !== undefined) updateData.permissions = data.permissions;

    return db.roleConfig.upsert({
      where: { role: role as any },
      create: {
        role: role as any,
        sidebarItems: data.sidebarItems ?? existing?.sidebarItems ?? [],
        homeWidgets: data.homeWidgets ?? existing?.homeWidgets ?? [],
        permissions: data.permissions ?? existing?.permissions ?? {},
        updatedBy,
      },
      update: updateData,
    });
  },

  // User Configuration
  async findUserConfig(userId: string) {
    return prisma.userConfig.findUnique({ where: { userId } });
  },

  async upsertUserConfig(userId: string, data: { sidebarItems?: string[]; homeWidgets?: string[]; permissions?: Record<string, boolean> }, existing: any, updatedBy: string, db: Db = prisma) {
    const updateData: Record<string, any> = { updatedAt: new Date(), updatedBy };
    if (data.sidebarItems !== undefined) updateData.sidebarItems = data.sidebarItems;
    if (data.homeWidgets !== undefined) updateData.homeWidgets = data.homeWidgets;
    if (data.permissions !== undefined) updateData.permissions = data.permissions;

    return db.userConfig.upsert({
      where: { userId },
      create: {
        userId,
        sidebarItems: data.sidebarItems ?? existing?.sidebarItems ?? [],
        homeWidgets: data.homeWidgets ?? existing?.homeWidgets ?? [],
        permissions: data.permissions ?? existing?.permissions ?? {},
        updatedBy,
      },
      update: updateData,
    });
  },

  async findUserByUsername(username: string) {
    return prisma.user.findUnique({ where: { username } });
  },

  async findUserById(id: string) {
    return prisma.user.findUnique({ where: { id } });
  },

  // Field IDs
  async findAllFieldIds() {
    return prisma.fieldIdConfig.findMany({ orderBy: { fieldId: 'asc' } });
  },

  async findFieldId(fieldId: string) {
    return prisma.fieldIdConfig.findUnique({ where: { fieldId } });
  },

  async updateFieldId(fieldId: string, displayName: string, updatedBy: string, db: Db = prisma) {
    return db.fieldIdConfig.update({
      where: { fieldId },
      data: { displayName: displayName.trim(), updatedBy, updatedAt: new Date() },
    });
  },

  // Raw query for User ID next (D-CFG-3, 2026-10-22).
  //
  // Only usernames shaped exactly like a generated id count: the literal prefix
  // (separator included) followed by exactly `width` digits. The old queries took
  // the trailing digit run of EVERY username under the prefix (or, with no prefix,
  // of every username at all) and cast it AS INTEGER: one username ending in more
  // than 10 digits overflowed (Postgres 22003) and the endpoint answered 400 to
  // every caller, and any shorter stray tail (`admin2`, a timestamped tool user)
  // set the next number and produced an id longer than the configured length.
  // NUMERIC + ::text keeps a 20-digit id (the schema's maximum length, beyond
  // BIGINT) exact; the caller does the +1 in BigInt. The prefix is matched as a
  // literal (regex-escaped) — LIKE treated a '_' separator as a wildcard.
  async getMaxUserIdNum(prefix: string, width: number) {
    const literal = prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
    return prisma.$queryRawUnsafe(
      `SELECT MAX(CAST(SUBSTRING(username FROM $2::text) AS NUMERIC))::text AS max_num FROM users WHERE username ~ $1::text`,
      `^${literal}[0-9]{${width}}$`,
      `[0-9]{${width}}$`,
    ) as Promise<{ max_num: string | null }[]>;
  },
};
