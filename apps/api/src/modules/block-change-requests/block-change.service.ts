import { Prisma, BlockChangeStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { enumValuesContaining } from '../../lib/enum-search.js';
import { AppError } from '../../lib/errors.js';
import { requireRemark } from '../../lib/remarks.js';
import type { RequestContext } from '../../types/context.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { getLogger } from '../../lib/logger.js';

const blockChangeLog = getLogger('block-change-requests', 'application');

export const blockChangeService = {
  /**
   * Cross-block mode (config `block-change-approval.mode`):
   *   - 'NONE'     → no cross-block check at all; clean any filter in any block.
   *   - 'CONFIRM'  → operator self-confirm (no approval); the default.
   *   - 'APPROVAL' → formal block-change request that an approver must approve.
   * For CONFIRM/APPROVAL: online only — OFFLINE never gates (the FE shows an
   * informational notice and the server auto-passes offline replays). Defaults
   * to 'CONFIRM' when the config row/key is absent.
   */
  async getMode(): Promise<'NONE' | 'CONFIRM' | 'APPROVAL'> {
    const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'block-change-approval' } });
    const mode = (cfg?.configValue as any)?.mode;
    if (mode === 'NONE') return 'NONE';
    if (mode === 'APPROVAL') return 'APPROVAL';
    return 'CONFIRM';
  },

  async create(ctx: RequestContext, data: {
    filterId: string; filterName: string;
    fromBlockId: string; fromBlockName: string;
    toBlockId: string; toBlockName: string;
    reason?: string;
  }) {
    // Required in every mode (2026-12-01): >= 3 once trimmed, max 500. The route
    // checks it before the signature; this covers any other caller. The TRIMMED
    // text is stored and audited.
    const reason = requireRemark(data.reason, { label: 'Reason', max: 500 });
    // QA-D004 (2026-10-19): the duplicate check and the insert were two separate
    // statements, so simultaneous submits could each pass the check and create
    // duplicate PENDING requests. One transaction now takes a row lock on the
    // filter first (a second submit waits, then sees the first request), and the
    // audit row joins it so a refused submit leaves no BLOCK_CHANGE_REQUESTED row.
    // An unknown filterId locks nothing; behaviour for it is unchanged.
    const request = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM asset_instances WHERE id = ${data.filterId}::uuid FOR UPDATE`;

      const existing = await tx.blockChangeRequest.findFirst({
        where: { filterId: data.filterId, toBlockId: data.toBlockId, status: 'PENDING' },
      });
      if (existing) throw new AppError(409, 'DUPLICATE_REQUEST', 'A pending request already exists for this filter and block');

      // Build the row from explicit named fields — never spread the request body.
      // `data` arrives as `req.body as any` and the POST schema does not set
      // additionalProperties:false, so a spread let a requester supply real model
      // columns: `status:'APPROVED'` self-forged the approval that hasApproval()
      // checks (bypassing the cross-block gate with no approver), and
      // `manualEntry:true` disguised the row as a data-management insert.
      const created = await tx.blockChangeRequest.create({
        data: {
          filterId: data.filterId,
          filterName: data.filterName,
          fromBlockId: data.fromBlockId,
          fromBlockName: data.fromBlockName,
          toBlockId: data.toBlockId,
          toBlockName: data.toBlockName,
          reason,
          requestedBy: ctx.userSub,
          requestedByName: ctx.userId,
        },
      });

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'BLOCK_CHANGE_REQUESTED',
        targetType: 'block_change_request', targetId: created.id,
        afterValue: { filterId: data.filterId, fromBlock: data.fromBlockName, toBlock: data.toBlockName },
        // The requester's reason (2026-12-01): stored on the request but recorded
        // nowhere on this row before.
        reason,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);

      return created;
    });

    // Notify the approvers. Pre-fix, this row was created silently and the
    // configured approval-role users had no signal at all — they only knew
    // a request existed if they happened to visit /approvals (which polls
    // /pending-count). Reported 2026-05-25: "request was going to selected
    // role users or not" — answer was "not". Now we read the same config
    // key the approval gate (routes.ts:assertApprovalRoleAllowed) uses and
    // fan out a notification to that role + SUPER_ADMIN (who can always
    // approve). Failure is non-fatal — the request row is the source of
    // truth; the notification is convenience.
    try {
      const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'block-change-approval' } });
      const approvalRole = ((cfg?.configValue as any)?.approvalRole as string | undefined)?.trim() || 'ADMIN';
      const baseMsg = {
        type: 'BLOCK_CHANGE_REQUESTED' as const,
        title: 'Block Change Approval Needed',
        message: `${ctx.userId} requested approval to clean ${data.filterName} (from ${data.fromBlockName}) in ${data.toBlockName}. Reason: ${reason}`,
        metadata: {
          requestId: request.id,
          filterId: data.filterId,
          filterName: data.filterName,
          fromBlockId: data.fromBlockId,
          fromBlockName: data.fromBlockName,
          toBlockId: data.toBlockId,
          toBlockName: data.toBlockName,
          requestedByName: ctx.userId,
        },
        createdBy: ctx.userId,
      };
      await notifyAfterCommit({ ...baseMsg, forRole: approvalRole });
      // Also notify SUPER_ADMIN unless it IS the configured role (avoid duplicate).
      if (approvalRole !== 'SUPER_ADMIN') {
        await notifyAfterCommit({ ...baseMsg, forRole: 'SUPER_ADMIN' });
      }
    } catch (e) {
      blockChangeLog.error({ err: e }, 'Failed to dispatch block-change approval notification');
    }

    return request;
  },

  /**
   * One page of requests, plus `statusCounts` (2026-12-02, F-21).
   *
   * - `from` / `to` bound `createdAt` (when it was requested); a bare date is
   *   the server's local day at both ends (lib/date-range-guard.ts). The Filter
   *   Data Management Block Changes tab showed a From/To and never sent it.
   * - `search` matches filter, from/to block, requester (contains, any case)
   *   or a status whose name contains it: the console filtered those fields in
   *   the browser, over the current page only.
   * - `statusCounts` counts every status in the SAME scope (mine / range /
   *   search, never the status tab), so the Approvals tiles show real totals;
   *   they counted the rows of the page on screen.
   */
  async list(ctx: RequestContext, query: {
    status?: string; page?: number; limit?: number; mine?: boolean;
    from?: string; to?: string; search?: string;
  }) {
    const page = query.page ?? 1;
    const limit = (query.limit ?? 20) /* no page-size cap (operator decision 2026-09-04): callers get the size they ask for */;

    const scope: Prisma.BlockChangeRequestWhereInput[] = [];
    if (query.mine) scope.push({ requestedBy: ctx.userSub });
    if (query.from || query.to) {
      const createdAt: { gte?: Date; lte?: Date } = {};
      if (query.from) createdAt.gte = rangeStartOrThrow(query.from, 'from');
      if (query.to) createdAt.lte = rangeEndOrThrow(query.to, 'to');
      scope.push({ createdAt });
    }
    const term = query.search?.trim();
    if (term) {
      const statuses = enumValuesContaining(Object.values(BlockChangeStatus), term);
      scope.push({
        OR: [
          { filterName: { contains: term, mode: 'insensitive' } },
          { fromBlockName: { contains: term, mode: 'insensitive' } },
          { toBlockName: { contains: term, mode: 'insensitive' } },
          { requestedByName: { contains: term, mode: 'insensitive' } },
          ...(statuses.length ? [{ status: { in: statuses } }] : []),
        ],
      });
    }
    const parts: Prisma.BlockChangeRequestWhereInput[] = [
      ...scope,
      ...(query.status && query.status !== 'ALL' ? [{ status: query.status as BlockChangeStatus }] : []),
    ];
    const where: Prisma.BlockChangeRequestWhereInput = parts.length ? { AND: parts } : {};
    const scopeWhere: Prisma.BlockChangeRequestWhereInput = scope.length ? { AND: scope } : {};

    const [data, total, grouped] = await Promise.all([
      prisma.blockChangeRequest.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.blockChangeRequest.count({ where }),
      prisma.blockChangeRequest.groupBy({ by: ['status'], where: scopeWhere, _count: { _all: true } }),
    ]);
    const statusCounts: Record<BlockChangeStatus | 'ALL', number> = { PENDING: 0, APPROVED: 0, REJECTED: 0, EXPIRED: 0, ALL: 0 };
    for (const g of grouped) {
      statusCounts[g.status] = g._count._all;
      statusCounts.ALL += g._count._all;
    }

    return { data, total, page, limit, totalPages: Math.ceil(total / limit), statusCounts };
  },

  async pendingCount(_ctx: RequestContext) {
    const where: any = { status: 'PENDING' };
    return prisma.blockChangeRequest.count({ where });
  },

  async process(ctx: RequestContext, id: string, action: 'approve' | 'reject', rawComment?: unknown) {
    // Decision remarks are required (2026-12-01): >= 3 once trimmed, max 500.
    // The routes check before the signature; this covers any other caller.
    const comment = requireRemark(rawComment, { label: 'Remarks', max: 500 });
    const request = await prisma.blockChangeRequest.findUnique({ where: { id } });
    if (!request) throw new AppError(404, 'NOT_FOUND', 'Request not found');
    if (request.status !== 'PENDING') throw new AppError(409, 'ALREADY_PROCESSED', `Request already ${request.status.toLowerCase()}`);
    // AZ-09 (2026-12-15): fail CLOSED, like the PM, replacement and filter workflows. A caller with no id
    // cannot prove it is someone other than the requester. Checked before the remark reaches the record.
    if (!ctx.userSub) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'The signing user could not be identified, so separation of duties cannot be verified.');
    }
    // Audit 2026-09-24 (C-F8): the requester cannot decide their own request.
    if (request.requestedBy === ctx.userSub) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve or reject your own block change request.');
    }

    const newStatus = action === 'approve' ? 'APPROVED' : 'REJECTED';
    // The decision and its audit row commit together (2026-12-03): the row used
    // to be written after the commit, so a failed audit write left a decided
    // request (an approval the cleaning gate then honours) with no §11 record.
    // The requester's notification follows the commit.
    const updated = await prisma.$transaction(async (tx) => {
      // C-F8 (cont.): claim the PENDING row atomically so two concurrent decisions
      // cannot both succeed and both write an audit row.
      const claimed = await tx.blockChangeRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: newStatus,
          processedBy: ctx.userSub,
          processedByName: ctx.userId,
          processedComment: comment,
          processedAt: new Date(),
        },
      });
      if (claimed.count === 0) throw new AppError(409, 'ALREADY_PROCESSED', 'Request was already decided by someone else.');
      const row = (await tx.blockChangeRequest.findUnique({ where: { id } }))!;

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: action === 'approve' ? 'BLOCK_CHANGE_APPROVED' : 'BLOCK_CHANGE_REJECTED',
        targetType: 'block_change_request', targetId: id,
        beforeValue: { status: 'PENDING' },
        afterValue: { status: newStatus, comment },
        // The decision remarks in the row's own reason column (2026-12-01).
        reason: comment,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return row;
    });

    // Close the loop: tell the requester their request was processed.
    // `requestedByName` is the username stamp written in create(); it matches
    // the `forUserId` field convention used elsewhere (see auth.service.ts
    // createNotification calls).
    try {
      await notifyAfterCommit({
        type: action === 'approve' ? 'BLOCK_CHANGE_APPROVED' : 'BLOCK_CHANGE_REJECTED',
        title: action === 'approve' ? 'Block Change Approved' : 'Block Change Rejected',
        message: action === 'approve'
          ? `Your request to clean ${request.filterName} in ${request.toBlockName} was approved by ${ctx.userId}.${comment ? ` Note: ${comment}` : ''}`
          : `Your request to clean ${request.filterName} in ${request.toBlockName} was rejected by ${ctx.userId}.${comment ? ` Reason: ${comment}` : ''}`,
        forUserId: request.requestedByName,
        metadata: {
          requestId: id,
          filterId: request.filterId,
          filterName: request.filterName,
          toBlockId: request.toBlockId,
          toBlockName: request.toBlockName,
          processedByName: ctx.userId,
          comment,
        },
        createdBy: ctx.userId,
      });
    } catch (e) {
      blockChangeLog.error({ err: e }, 'Failed to dispatch block-change process notification');
    }

    return updated;
  },

  /**
   * How long an APPROVED request stays usable. Config `autoExpireHours`
   * (default 24); 0 means never expire.
   */
  async getAutoExpireHours(): Promise<number> {
    const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'block-change-approval' } });
    const raw = (cfg?.configValue as any)?.autoExpireHours;
    const hours = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(hours) && hours > 0 ? hours : 0;
  },

  /**
   * Is there a usable approval for this filter→block?
   *
   * Expiry is evaluated HERE, at read time, rather than by a sweep: the config
   * value can change at any moment, and a row that has merely aged out is not a
   * different kind of record — it's just no longer usable. (The row keeps
   * status APPROVED until something consumes it; the gate is what enforces the
   * window, and current-state reports through this same call so the UI agrees.)
   *
   * `autoExpireHours` was pure config theater before 2026-07-15 — editable on
   * Config → Role Assignments and read by nothing at all.
   */
  async hasApproval(filterId: string, toBlockId: string): Promise<boolean> {
    const approved = await prisma.blockChangeRequest.findFirst({
      where: { filterId, toBlockId, status: 'APPROVED' },
      orderBy: { processedAt: 'desc' },
    });
    if (!approved) return false;

    const hours = await this.getAutoExpireHours();
    if (hours === 0) return true;

    // processedAt is stamped at approval; fall back to createdAt for any legacy
    // row approved before that column was populated.
    const approvedAt = approved.processedAt ?? approved.createdAt;
    if (!approvedAt) return true;
    return approvedAt.getTime() >= Date.now() - hours * 3_600_000;
  },

  /**
   * Audit 2026-05-05 fix #7 documented a tx-aware consume so the find+update
   * would happen under the same row lock as the cycle insert — but it was
   * written and never wired, so until 2026-07-15 NOTHING consumed an approval.
   * Now start-cycle spends it inside its $transaction.
   *
   * The non-transactional `consumeApproval` and the unused `hasApprovalTx` were
   * removed at the same time: both had zero callers, and keeping a consume that
   * runs outside the caller's lock only invites reintroducing the race.
   *
   * Spend one APPROVED request. Returns how many rows were consumed — 0 means
   * the approval was already spent (or never existed), which the caller MUST
   * treat as "not approved". That count is what makes the gate single-use under
   * concurrency: validateBlockChange's read happens outside the start-cycle
   * transaction, so two racing starts can both see hasApproval=true; only the
   * one whose updateMany actually flips APPROVED→EXPIRED under the row lock may
   * proceed.
   */
  async consumeApprovalTx(tx: any, filterId: string, toBlockId: string): Promise<number> {
    const { count } = await tx.blockChangeRequest.updateMany({
      where: { filterId, toBlockId, status: 'APPROVED' },
      data: { status: 'EXPIRED' },
    });
    return count;
  },
};
