import { prisma } from '../../lib/prisma.js';
import { storedUsername } from '../../lib/username.js';
import { auditLog, type AuditTx } from '../../lib/audit.js';
import { typedText } from '../../lib/typed-text.js';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { userService, assertCanManageTarget, accountReachFor, assertNotLocked, type InCallerTx } from '../users/user.service.js';
import { userRepository } from '../users/user.repository.js';
import { updateUserSchema, generatePassword, isDepartmentValid, DEPARTMENT_MAX } from '@digilog/shared';
import type { PasswordGeneratorPolicy } from '@digilog/shared';
import { authRepository } from '../auth/auth.repository.js';
import type { RequestContext } from '../../types/context.js';
import { requireRemark } from '../../lib/remarks.js';
import { assertNotDirectoryManaged, isDirectoryManagedNow } from '../auth/password-check.js';
import { notifyAfterCommit } from '../../lib/notify-after-commit.js';
import { getLogger } from '../../lib/logger.js';

const adminRequestLog = getLogger('admin-requests', 'application');

/**
 * An approval's transaction holds the request row from its claim to its commit
 * (bcrypt hashing of a temporary password and the policy checks run inside it).
 * Prisma's 5 s default is too tight for a busy PC; the statement limit is 30 s.
 */
const APPROVAL_TX_TIMEOUT_MS = 30_000;

/** The account a request acts on: its trimmed requestData.username (the approval reads it the same way). */
function targetUsernameOf(r: { requestData: unknown }): string {
  return String(((r.requestData ?? {}) as Record<string, unknown>).username ?? '').trim();
}

/**
 * The request types that act on an EXISTING account (requestData.username): their approval runs the account-management
 * rule (assertCanProcess). WAPT-07 (2026-12-16): the list marks those the caller may not manage.
 */
const ACCOUNT_TARGET_TYPES = new Set(['FORGOT_PASSWORD', 'UNLOCK', 'ENABLE_ACCOUNT', 'DISABLE_ACCOUNT', 'MODIFY_USER']);

/**
 * A pending request whose approval a LOCKED account refuses (2026-12-02): a
 * Forgot Password (a reset would lift the lock) and a status change (only
 * Unlock changes a locked account's status).
 */
function isLockSensitive(r: { status: string; requestType: string; requestData: unknown }): boolean {
  if (r.status !== 'PENDING') return false;
  if (r.requestType === 'FORGOT_PASSWORD') return true;
  return r.requestType === 'MODIFY_USER'
    && String(((r.requestData ?? {}) as Record<string, unknown>).modifyField ?? '').trim() === 'status';
}

/**
 * Operator 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md): the requester's
 * remarks and the approver's remarks are both mandatory (THE remarks rule,
 * >= 3 characters after trimming), capped at the column's 500. The routes check
 * them before anything else (and before the signature); create() / process()
 * check again for any other caller.
 */
export const ADMIN_REQUEST_REMARKS_MAX = 500;
export function requireRequesterRemarks(value: unknown): string {
  return requireRemark(value, { kind: 'remark', max: ADMIN_REQUEST_REMARKS_MAX });
}
export function requireAdminRemarks(value: unknown): string {
  return requireRemark(value, { kind: 'remark', max: ADMIN_REQUEST_REMARKS_MAX });
}

/**
 * Department is mandatory for every user account (operator 2026-12-01), so a
 * new-account request must carry one — refused at SUBMIT, not discovered at
 * approval. Same rule as the shared `departmentSchema` (trimmed, 1–50).
 */
export function requireRequestDepartment(value: unknown): string {
  if (!isDepartmentValid(value)) {
    const tooLong = typeof value === 'string' && value.trim().length > DEPARTMENT_MAX;
    throw new AppError(400, tooLong ? 'DEPARTMENT_TOO_LONG' : 'DEPARTMENT_REQUIRED', tooLong
      ? `Department must be ${DEPARTMENT_MAX} characters or fewer.`
      : 'Department is required for a new-account request.');
  }
  return (value as string).trim();
}


/**
 * What the request is ABOUT — the subject — not who asked for it.
 *
 * 2026-09-02 (operator report): the audit name was built from the REQUESTER, so
 * a request by 101010 (ADMIN) to create user 101021 as SUPERVISOR was recorded
 * as `"Create User — Admin User (101010)"`. The account being created, and the
 * role being asked for, appeared nowhere in the trail — the two facts an
 * inspector most needs. Same for unlock/enable/disable, which named the
 * requester instead of the account being acted on.
 *
 * Requester and subject are frequently different people, and for CREATE_USER the
 * subject does not exist yet, so it can only come from the submitted payload.
 */
export function describeRequestSubject(requestType: string, data: Record<string, any>): string {
  const username = String(data?.username ?? '').trim();
  switch (requestType) {
    case 'CREATE_USER': {
      const fullName = String(data?.fullName ?? '').trim();
      const role = String(data?.requestedRole ?? '').trim();
      const who = [username || '(no user ID)', fullName ? `(${fullName})` : ''].filter(Boolean).join(' ');
      return role ? `${who}, role ${role}` : who;
    }
    case 'MODIFY_USER': {
      const field = String(data?.modifyField ?? '').trim();
      const value = data?.newValue === undefined || data?.newValue === null ? '' : String(data.newValue).trim();
      if (!field) return username || '(no user ID)';
      // "101020, role OPERATOR -> SUPERVISOR"; older rows without currentRole
      // keep the original "101020, role -> SUPERVISOR".
      const from = data?.currentRole ? `${String(data.currentRole).trim()} ` : '';
      return `${username || '(no user ID)'}, ${field} ${from}-> ${value || '(blank)'}`;
    }
    default:
      // UNLOCK / ENABLE_ACCOUNT / DISABLE_ACCOUNT / FORGOT_PASSWORD all act on
      // one existing account.
      return username || '(no user ID)';
  }
}

/**
 * The subject as STRUCTURED fields alongside the readable label, so an inspector
 * can filter on the target account without parsing a sentence.
 */
export function subjectFields(requestType: string, data: Record<string, any>) {
  const out: Record<string, unknown> = {
    targetUsername: String(data?.username ?? '').trim() || null,
  };
  if (requestType === 'CREATE_USER') {
    out.targetFullName = String(data?.fullName ?? '').trim() || null;
    out.requestedRole = String(data?.requestedRole ?? '').trim() || null;
  }
  if (requestType === 'MODIFY_USER') {
    out.modifyField = String(data?.modifyField ?? '').trim() || null;
    if (data?.currentRole) out.currentRole = data.currentRole;
    out.newValue = data?.newValue ?? null;
  }
  return out;
}

/**
 * The requester's role, resolved SERVER-side from their employee ID.
 *
 * 2026-09-02: the audit rows recorded who submitted a request but never their
 * role — `ADMIN_REQUEST_SUBMITTED` passed `userId` and omitted `userRole`
 * entirely, so `audit_trail.user_role` was blank on every submission. An
 * inspector could see that 101010 asked for an account change but not the
 * authority they held when they asked.
 *
 * Never taken from the client: the contact-admin form is a PUBLIC endpoint, so a
 * self-declared role would be an unauthenticated claim written into a §11
 * record. Returns null when the ID matches no user (legacy rows, typos) — the
 * audit clause degrades to the id alone rather than asserting something false.
 */
async function resolveRequesterRole(employeeId: string | null | undefined, db: Pick<AuditTx, 'user' | '$queryRaw'> = prisma): Promise<string | null> {
  const id = (employeeId ?? '').trim();
  if (!id) return null;
  // 2026-12-04: no longer catches. Inside the approval's transaction a swallowed
  // failure would leave Postgres refusing every later statement with an unrelated
  // message; a database that cannot answer this cannot record the decision either.
  // The typed Employee ID, whatever its case (AUTH-03, lib/username.ts).
  const stored = await storedUsername(db, id);
  const user = stored == null ? null : await db.user.findUnique({ where: { username: stored }, select: { role: true } });
  return user?.role ?? null;
}

/**
 * 2026-10-01 (operator request): a Modify User request changes the ROLE only.
 * The public form offers nothing else, and the server refuses anything else, so
 * a hand-crafted submission cannot ask for an email / name / status change.
 *
 * `currentRole` is stamped from the users table, never taken from the client,
 * so the approver sees the real "from" role as it was when the request was made.
 * Requests submitted before this change (other fields) can still be approved —
 * executeApproval is unchanged.
 */
async function validateRoleChangeRequest(raw: Record<string, unknown>): Promise<Record<string, unknown>> {
  const username = String(raw.username ?? '').trim();
  const newRole = String(raw.newValue ?? '').trim();
  if (String(raw.modifyField ?? '').trim() !== 'role') {
    throw new ValidationError('Only the role can be changed through a Modify User request');
  }
  if (!username) throw new ValidationError('Employee ID of the account to modify is required');
  if (!newRole) throw new ValidationError('New role is required');
  const stored = await storedUsername(prisma, username);
  const user = stored == null ? null : await prisma.user.findUnique({ where: { username: stored }, select: { role: true } });
  if (!user || stored == null) throw new ValidationError(`Employee ID "${username}" does not exist`);
  // A SUPER_ADMIN account is never the subject of, nor the result of, a public request.
  if (user.role === 'SUPER_ADMIN' || newRole === 'SUPER_ADMIN') {
    throw new ValidationError('This role change cannot be requested here');
  }
  const role = await prisma.role.findUnique({ where: { name: newRole }, select: { isActive: true } });
  if (!role?.isActive) throw new ValidationError(`Role "${newRole}" is not an active role`);
  if (newRole === user.role) throw new ValidationError('The new role must differ from the current role');
  // The stored spelling, so the approval finds the same account (and the record names it as it is).
  return { username: stored, modifyField: 'role', currentRole: user.role, newValue: newRole };
}

export const adminRequestService = {
  async create(data: {
    requestType: string;
    requesterName: string;
    requesterEmployeeId?: string;
    requesterEmail?: string;
    requestData: Record<string, unknown>;
    remarks?: string;
  }) {
    // 2026-12-01: mandatory on the server too (only the page asked before). The
    // stored and audited text is the remark as typed, trimmed (DECISIONS #83).
    const remarks = requireRequesterRemarks(typeof data.remarks === 'string' ? typedText(data.remarks) : data.remarks);
    // Audit 2026-09-04 (Low #3): the public user-lookup now returns a MASKED name,
    // which the form echoes back as requesterName. When the employee ID matches a
    // user, the record carries that user's real name from the users table, not
    // whatever the caller typed.
    let requesterName = typedText(data.requesterName);
    if (data.requesterEmployeeId) {
      const knownName = await storedUsername(prisma, typedText(data.requesterEmployeeId));
      const known = knownName == null ? null : await prisma.user.findUnique({ where: { username: knownName }, select: { fullName: true } });
      if (known?.fullName) requesterName = known.fullName;
    }
    if (data.requestType === 'MODIFY_USER') {
      data = { ...data, requestData: await validateRoleChangeRequest(data.requestData ?? {}) };
    }
    if (data.requestType === 'CREATE_USER') {
      // WAPT-33 (operator 2026-12-17): nobody may ask for a SUPER_ADMIN account from the sign-in page, like a role
      // CHANGE to it (validateRoleChangeRequest). The form never offers it; a hand-made request is refused here,
      // before anything is written. A request stored before this rule is still refused at approval to anyone below
      // SUPER_ADMIN (userService.assertCanCreate, AZ-07).
      if (String((data.requestData ?? {}).requestedRole ?? '').trim().toUpperCase() === 'SUPER_ADMIN') {
        throw new ValidationError('This role cannot be requested here');
      }
      // 2026-12-01: a new account needs a department; stored as typed, trimmed.
      const department = requireRequestDepartment((data.requestData ?? {}).department);
      data = { ...data, requestData: { ...(data.requestData ?? {}), department: requireRequestDepartment(typedText(department)) } };
    }
    const requesterEmployeeId = data.requesterEmployeeId ? typedText(data.requesterEmployeeId) : null;
    // A read, resolved before the transaction opens (same value the audit row
    // always carried: the role of the user the stored employee id names).
    const requesterRole = await resolveRequesterRole(requesterEmployeeId);

    // The request and its ADMIN_REQUEST_SUBMITTED row are one transaction
    // (2026-12-03): a stored request never lacks the record of its submission.
    // The admins' notification is written after the commit, as before.
    const request = await prisma.$transaction(async (tx) => {
      const request = await tx.adminRequest.create({
        data: {
          requestType: data.requestType,
          requesterName,
          requesterEmployeeId,
          requesterEmail: data.requesterEmail ?? null,
          requestData: data.requestData as any,
          remarks,
          status: 'PENDING',
        },
      });

      // Audit log (no userId since this is a public endpoint)
      const requesterLabel = request.requesterEmployeeId
        ? `${request.requesterName} (${request.requesterEmployeeId})`
        : request.requesterName;
      // The NAME describes the subject; the requester is carried separately by
      // {requesterClause}. It used to be the requester in both places.
      const subject = describeRequestSubject(request.requestType, data.requestData ?? {});
      const submittedName = `${formatRequestType(request.requestType)}: ${subject}`;
      await auditLog({
        // Audit 2026-09-24 (api #4): the submit endpoint is PUBLIC, so the typed
        // employee id is a claim, not an identity — it must not land in user_id
        // as if that user had acted. The claim stays in afterValue.
        userId: `unverified:${request.requesterEmployeeId ?? 'unknown'}`,
        // Was omitted entirely, leaving audit_trail.user_role blank on every
        // submission. The requester's authority is part of the record.
        userRole: requesterRole ?? undefined,
        action: 'ADMIN_REQUEST_SUBMITTED',
        targetType: 'admin_request',
        targetId: request.id,
        afterValue: {
          name: submittedName,
          requestType: request.requestType,
          operation: formatRequestType(request.requestType),
          requesterName: request.requesterName,
          requesterEmployeeId: request.requesterEmployeeId,
          requesterRole,
          ...subjectFields(request.requestType, data.requestData ?? {}),
          remarks,
        },
        // 2026-12-01 (contract rule 2): the requester's typed remarks first, verbatim,
        // then the system sentence this column carried before.
        reason: `${remarks} — ${formatRequestType(request.requestType)} request for ${subject}, submitted by ${requesterLabel}`,
        signatureMeaning: `Admin request (${formatRequestType(request.requestType)}) for ${subject}, submitted by ${requesterLabel}`,
      }, tx);
      return request;
    });

    // Create notification for admins. After the commit and never failing the
    // submission (2026-12-04): a refused insert used to answer 500 for a request
    // that WAS stored, and the requester then submitted it again.
    await notifyAfterCommit({
      type: 'USER_CREATION_REQUEST_SUBMITTED',
      title: `New ${formatRequestType(request.requestType)} Request`,
      // G-04 (security audit 2026-12-10): the request is public, so the name on it
      // is a claim. The admins' notice says so, like the Admin Requests page.
      message: `${request.requesterName} submitted a ${formatRequestType(request.requestType).toLowerCase()} request. Identity not verified: confirm with the person before approving.`,
      forRole: 'SUPER_ADMIN',
      metadata: { requestId: request.id, requestType: request.requestType },
    });

    return request;
  },

  async list(status?: string, callerRole?: string) {
    const where = status ? { status } : {};
    const rows = await prisma.adminRequest.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
    });
    // 2026-12-02: say which PENDING requests cannot be approved because their
    // account is LOCKED (Unlock is the only way out of a lock): a Forgot Password
    // and a status change. Same lookup as the approval's own check
    // (assertCanProcess / checkModifyUser: the trimmed requestData.username), so
    // the page never hides Approve on a request the server would accept.
    const lockedNames = new Set<string>();
    const candidates = [...new Set(rows.filter(isLockSensitive).map(targetUsernameOf))].filter(Boolean);
    for (const username of candidates) {
      const user = await userRepository.findByUsername(username);
      if (user?.status === 'LOCKED') lockedNames.add(username);
    }
    // WAPT-07 (2026-12-16): say which PENDING requests are about an account the caller may not manage (a peer ADMIN's,
    // for an ADMIN). Approving them is refused (403, before the signature); rejecting stays allowed.
    const outOfReachNames = new Set<string>();
    if (callerRole && callerRole !== 'SUPER_ADMIN') {
      const canReach = await accountReachFor(callerRole);
      const names = [...new Set(rows.filter((r) => r.status === 'PENDING' && ACCOUNT_TARGET_TYPES.has(r.requestType)).map(targetUsernameOf))].filter(Boolean);
      for (const username of names) {
        const user = await userRepository.findByUsername(username);
        if (user && !canReach((user as any).role)) outOfReachNames.add(username);
      }
    }
    return rows.map((r) => {
      const locked = isLockSensitive(r) && lockedNames.has(targetUsernameOf(r));
      const outOfReach = r.status === 'PENDING' && ACCOUNT_TARGET_TYPES.has(r.requestType) && outOfReachNames.has(targetUsernameOf(r));
      return locked || outOfReach
        ? { ...r, ...(locked ? { targetLocked: true } : {}), ...(outOfReach ? { targetOutOfReach: true } : {}) }
        : r;
    });
  },

  async pendingCount() {
    return prisma.adminRequest.count({ where: { status: 'PENDING' } });
  },

  async getById(id: string) {
    return prisma.adminRequest.findUnique({ where: { id } });
  },

  /**
   * Every refusal process() can give before it claims the request. D03-09 / F-42
   * (2026-10-22): the route runs this BEFORE the re-auth gate, from the STORED
   * request, so a request that will be refused costs no password and leaves no
   * REAUTH_* row; process() runs it again (the claim below still settles races).
   * Approving a MODIFY_USER request runs that change's own checks (field, user,
   * value, and what PUT /api/users/:id would refuse).
   */
  async assertCanProcess(id: string, action: 'approve' | 'reject', ctx: RequestContext) {
    const request = await prisma.adminRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundError('Request not found');
    if (request.status !== 'PENDING') throw new ValidationError('Request has already been processed');
    if (action === 'approve' && request.requestType === 'MODIFY_USER') {
      const { user, parsed } = await checkModifyUser((request.requestData ?? {}) as Record<string, any>);
      await userService.assertCanUpdate(user.id, { ...parsed }, ctx);
    }
    // 2026-12-02: a Forgot Password request for a company-directory account
    // cannot be approved — its password belongs to the directory (409
    // PASSWORD_MANAGED_BY_DIRECTORY). Refused before the signature; reject it.
    // 2026-12-02: nor for a LOCKED account (409 ACCOUNT_LOCKED_USE_UNLOCK) — a
    // reset would lift the lock, and Unlock is the only way out of one.
    if (action === 'approve' && request.requestType === 'FORGOT_PASSWORD') {
      // AZ-07 (security audit 2026-12-10): the target must exist and be one the approver may manage, checked here
      // like the lock and the directory (it was found missing / out of reach only after the signature).
      const { user: target } = await loadManageableTarget((request.requestData ?? {}) as Record<string, any>, ctx);
      assertNotLocked(target as Parameters<typeof assertNotLocked>[0]);
      await assertNotDirectoryManaged(target as Parameters<typeof assertNotDirectoryManaged>[0]);
    }
    // AZ-07: Unlock / Enable / Disable name an account the approver must be allowed to manage; the approval
    // refused a missing or higher-ranked one only after the signature.
    if (action === 'approve' && ['UNLOCK', 'ENABLE_ACCOUNT', 'DISABLE_ACCOUNT'].includes(request.requestType)) {
      await loadManageableTarget((request.requestData ?? {}) as Record<string, any>, ctx);
    }
    // 2026-12-01: a new-account request submitted before department became
    // mandatory cannot be approved (userService.create would refuse it AFTER the
    // claim). Refused here, before the signature; the approver rejects it and the
    // requester sends a new one with the department.
    if (action === 'approve' && request.requestType === 'CREATE_USER'
      && !isDepartmentValid(((request.requestData ?? {}) as Record<string, unknown>).department)) {
      throw new AppError(400, 'DEPARTMENT_REQUIRED',
        'This new-account request has no department, which is now required. Reject it and ask for a new request with the department.');
    }
    // AZ-07: everything creating the account would refuse (no role, a role the approver may not give or that does
    // not exist, a User ID that is taken or breaks the User ID rules), checked before the signature by the same
    // function userService.create runs.
    if (action === 'approve' && request.requestType === 'CREATE_USER') {
      const account = await newAccountFrom(request);
      await userService.assertCanCreate({ ...account, password: await generateTempPassword() }, ctx);
    }
    return request;
  },

  async process(
    id: string,
    action: 'approve' | 'reject',
    adminRemarksIn: string,
    ctx: RequestContext,
  ) {
    const adminRemarks = requireAdminRemarks(adminRemarksIn);
    const request = await adminRequestService.assertCanProcess(id, action, ctx);

    const newStatus = action === 'approve' ? 'APPROVED' : 'REJECTED';

    // CLAIM the request before executing anything.
    //
    // This used to execute first and update after, so a failed action left the
    // request PENDING and retryable. But the PENDING check above is a
    // check-then-act with no lock: two admins clicking Approve within the same
    // moment both passed it and both ran executeApproval, issuing TWO temp
    // passwords for one FORGOT_PASSWORD request. The first admin's password is
    // overwritten by the second before they can read it out, so it fails at
    // login — and two audit rows claim the same approval.
    //
    // Claiming atomically means the loser matches zero rows and stops before any
    // side effect. The retry-on-failure contract is preserved by the catch below.
    const claim = (db: Pick<AuditTx, 'adminRequest'>) => db.adminRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: newStatus,
        adminRemarks: adminRemarks ? typedText(adminRemarks) : null,
        processedBy: ctx.userId,
        processedAt: new Date(),
      },
    });

    // The decision's audit row. `requesterRole` is resolved by the caller AFTER
    // any approval ran (see below), exactly when it always was.
    const decisionAudit = (actionOutcome: ActionOutcome, requesterRole: string | null) => {
      const requesterLabel = request.requesterEmployeeId
        ? `${request.requesterName} (${request.requesterEmployeeId})`
        : request.requesterName;
      const subject = describeRequestSubject(request.requestType, (request.requestData ?? {}) as Record<string, any>);
      const processedName = `${formatRequestType(request.requestType)}: ${subject}`;
      const auditCommon = {
        operation: formatRequestType(request.requestType),
        requesterName: request.requesterName,
        requesterEmployeeId: request.requesterEmployeeId,
        requesterRole,
        ...subjectFields(request.requestType, (request.requestData ?? {}) as Record<string, any>),
      };
      return {
        userId: ctx.userId,
        userRole: ctx.userRole,
        action: action === 'approve' ? 'ADMIN_REQUEST_APPROVED' : 'ADMIN_REQUEST_REJECTED',
        targetType: 'admin_request',
        targetId: id,
        beforeValue: { name: processedName, status: 'PENDING', ...auditCommon },
        afterValue: {
          name: processedName, status: newStatus, adminRemarks, ...auditCommon,
          // Only meaningful on an APPROVAL. A rejection never calls
          // executeApproval, so `actionOutcome` is empty and the old
          // `!== false` default made every rejected row claim actionTaken=true —
          // asserting an action for a request that was explicitly refused.
          actionTaken: action === 'approve' ? actionOutcome.actionTaken !== false : false,
          outcome: actionOutcome.message ?? null,
        },
        // 2026-09-02: both of these named neither the subject nor the signer —
        // the signature meaning read literally "... approved by admin", the word
        // "admin", on a 21 CFR Part 11 electronic signature. The meaning of a
        // signature has to say who signed it and what for.
        // 2026-12-01 (contract rule 2): the approver's typed remarks first, verbatim,
        // then the system sentence (it used to lead and end with the remarks).
        reason: `${adminRemarks} — ${formatRequestType(request.requestType)} request for ${subject} ${newStatus.toLowerCase()} by ${ctx.userId}`
          + (actionOutcome.message ? ` (${actionOutcome.message})` : ''),
        signatureMeaning: `Admin request (${formatRequestType(request.requestType)}) for ${subject}, `
          + `${newStatus.toLowerCase()} by ${ctx.userId} (${ctx.userRole})`
          + (action === 'approve' && actionOutcome.actionTaken === false ? ' — no action was required' : ''),
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        sessionId: ctx.sessionId,
      };
    };

    // Re-resolved at decision time rather than read back from anything the
    // submit path stashed — the role is whatever it is now, and the submitted
    // payload must not become a channel for asserting authority.
    if (action === 'reject') {
      // A rejection runs nothing else: the claim and its audit row are ONE
      // transaction (2026-12-03). It used to commit the claim and write the row
      // afterwards, so a failed audit write left a REJECTED request with no
      // §11 record of who rejected it; now the request stays PENDING.
      const requesterRole = await resolveRequesterRole(request.requesterEmployeeId);
      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await claim(tx);
        if (claimed.count === 0) throw new ValidationError('Request has already been processed');
        const row = await tx.adminRequest.findUniqueOrThrow({ where: { id } });
        await auditLog(decisionAudit({}, requesterRole), tx);
        return row;
      });
      return { ...updated };
    }

    // An APPROVAL is ONE transaction too (2026-12-04): the claim, the account
    // change with its own audit row (USER_CREATED / USER_UPDATED / PASSWORD_RESET
    // / ACCOUNT_UNLOCKED / USER_ENABLED / USER_DISABLED) and the decision's
    // ADMIN_REQUEST_APPROVED row commit together, or none of them does.
    //  - Two simultaneous approvals: the claim holds the request row until the
    //    commit, so the second waits on it, then matches nothing and stops
    //    ("already processed") before any side effect — the guarantee the
    //    separately committed claim used to give.
    //  - A refused action, or a failed audit write, rolls everything back: the
    //    request is PENDING again and nothing changed. Before, an action that
    //    failed was handed back by a second write, and a decision row that failed
    //    left the account changed and the request APPROVED with no §11 record of
    //    who approved it.
    //  - Ending sessions, the auth cache and notices follow the commit (`after`).
    // Lock order: the request row, the user row(s), then the audit chain (taken
    // by the account change's audit row; the decision row reuses it).
    const inTx: InCallerTx = { tx: undefined as unknown as InCallerTx['tx'], after: [] };
    const { updated, actionOutcome } = await prisma.$transaction(async (tx) => {
      inTx.tx = tx;
      const claimed = await claim(tx);
      if (claimed.count === 0) throw new ValidationError('Request has already been processed');
      const outcome = await executeApproval(request, ctx, adminRemarks, inTx);
      const row = await tx.adminRequest.findUniqueOrThrow({ where: { id } });
      // Read through the transaction: the requester of a new-account request may
      // be the account it has just created.
      const requesterRole = await resolveRequesterRole(request.requesterEmployeeId, tx);
      await auditLog(decisionAudit(outcome, requesterRole), tx);
      return { updated: row, actionOutcome: outcome };
    }, { timeout: APPROVAL_TX_TIMEOUT_MS });

    // Committed. A follow-up that fails now cannot undo the approval, and the
    // answer must still reach the approver: it carries the temporary password,
    // which exists nowhere else. So the failure is logged at error level AND
    // said in the answer, never turned into an error response.
    let followUpFailed = false;
    for (const step of inTx.after) {
      try {
        await step();
      } catch (err) {
        followUpFailed = true;
        adminRequestLog.error({ err, requestId: id, requestType: request.requestType },
          'Admin request approved and committed, but a follow-up step (ending sessions / auth cache) failed');
      }
    }
    const outcome: ActionOutcome = followUpFailed
      ? { ...actionOutcome, message: `${actionOutcome.message ?? 'Approved.'} Warning: a follow-up step failed after the approval was saved, so the account's open sessions may not have been ended (details in the server error log).` }
      : actionOutcome;

    return { ...updated, ...outcome };
  },
};

/**
 * The MODIFY_USER request's own checks, shared by assertCanProcess (before the
 * signature) and executeApproval (the write) — one rule, two callers.
 */
async function checkModifyUser(data: Record<string, any>) {
  const targetUsername = String(data.username ?? '').trim();
  const field = String(data.modifyField ?? '').trim();
  const newValue = data.newValue;
  if (!targetUsername) throw new ValidationError('Request is missing User ID');
  if (!field) throw new ValidationError('Request is missing modifyField');
  const allowed = new Set(['fullName', 'email', 'department', 'role', 'status']);
  if (!allowed.has(field)) throw new ValidationError(`Field "${field}" cannot be modified via admin request`);
  const user = await userRepository.findByUsername(targetUsername);
  if (!user) throw new NotFoundError(`User "${targetUsername}" not found`);
  // Audit 2026-09-24 (F6): `requestData` comes from the PUBLIC, unauthenticated
  // submit endpoint (`additionalProperties: true`) and was passed straight to
  // userService.update — bypassing updateUserSchema. A non-string email blew
  // up with a 500 for the approver; `status: 'EXPIRED'` / `'LOCKED'` (valid
  // Prisma enum values the schema forbids) went through. Validate exactly as
  // PUT /api/users/:id does.
  const parsed = updateUserSchema.safeParse({ [field]: newValue });
  if (!parsed.success) {
    throw new ValidationError(`Requested value for "${field}" is not valid: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return { user, parsed: parsed.data, targetUsername, field };
}

async function executeApproval(
  request: { id: string; requestType: string; requestData: unknown; requesterName: string; requesterEmail: string | null },
  ctx: RequestContext,
  adminRemarks: string,
  /** The approval's transaction: every account write joins it (2026-12-04). */
  inTx: InCallerTx,
): Promise<ActionOutcome> {
  const data = (request.requestData ?? {}) as Record<string, any>;
  // The account change an approval makes is audited on its own row (USER_UPDATED,
  // ACCOUNT_UNLOCKED, …), which needs a reason like any other account change
  // (2026-12-01). The approver's remarks come first, verbatim (contract rule 2),
  // then the request it came from, so the row reads as the consequence of that
  // decision. The suffix also keeps it over the 5-character minimum.
  const why = `${adminRemarks} — Approved admin request (${formatRequestType(request.requestType)}) ${request.id}`;
  switch (request.requestType) {
    case 'CREATE_USER': {
      const account = await newAccountFrom(request);
      const temporaryPassword = await generateTempPassword();
      await userService.create({ ...account, password: temporaryPassword }, ctx, inTx);
      return { username: account.username, temporaryPassword, message: `User "${account.username}" created.` };
    }

    case 'UNLOCK': {
      const { user, targetUsername } = await loadManageableTarget(data, ctx);
      // 2026-09-02: this used to unlock UNCONDITIONALLY. Approving an unlock for
      // an account that was never locked reset its password, forced a change,
      // terminated every live session, and wrote an ACCOUNT_UNLOCKED row
      // asserting a transition that never happened — a destructive no-reason
      // reset plus a false §11 record. The public user-lookup deliberately does
      // not expose status (enumeration oracle), so this check can only live here.
      //
      // Only LOCKED is unlockable. EXPIRED is deliberately NOT treated as
      // unlockable: unlock() issues a temporary password, so doing it here would
      // silently perform a password reset nobody asked for — the same surprise
      // this fix removes. Forgot Password is the request for that.
      if (user.status !== 'LOCKED') {
        return {
          username: targetUsername, actionTaken: false,
          message: `No action taken — account "${targetUsername}" is not locked (current status: ${user.status}).`
            + (user.status === 'EXPIRED'
              ? ' Its password has expired; submit a Forgot Password request to issue a new one.'
              : ''),
        };
      }
      // 2026-12-02: a company-directory account is unlocked WITHOUT a temporary
      // password — its password belongs to the directory (userService.unlock).
      if (await isDirectoryManagedNow(user)) {
        await userService.unlock(user.id, undefined, ctx, why, inTx);
        return {
          username: targetUsername, actionTaken: true,
          message: `Account "${targetUsername}" unlocked. The user signs in with their company directory password.`,
        };
      }
      const temporaryPassword = await generateTempPassword();
      await userService.unlock(user.id, temporaryPassword, ctx, why, inTx);
      return { username: targetUsername, temporaryPassword, actionTaken: true, message: `Account "${targetUsername}" unlocked.` };
    }

    case 'ENABLE_ACCOUNT': {
      const { user, targetUsername } = await loadManageableTarget(data, ctx);
      if (user.status === 'ENABLED') {
        return {
          username: targetUsername, actionTaken: false,
          message: `No action taken — account "${targetUsername}" is already enabled.`,
        };
      }
      // A LOCKED account is not enabled by flipping status: Unlock is the only way
      // out of a lock (2026-12-02; userService.enable refuses it too). Say so
      // instead of half-doing it.
      if (user.status === 'LOCKED') {
        return {
          username: targetUsername, actionTaken: false,
          message: `No action taken — account "${targetUsername}" is locked, not disabled. Submit an Unlock Account request to restore access.`,
        };
      }
      await userService.enable(user.id, ctx, why, inTx);
      return { username: targetUsername, actionTaken: true, message: `Account "${targetUsername}" enabled (was ${user.status}).` };
    }

    case 'DISABLE_ACCOUNT': {
      const { user, targetUsername } = await loadManageableTarget(data, ctx);
      if (user.status === 'DISABLED') {
        return {
          username: targetUsername, actionTaken: false,
          message: `No action taken — account "${targetUsername}" is already disabled.`,
        };
      }
      // 2026-12-02: a LOCKED account leaves its lock only through Unlock
      // (userService.disable refuses it) — the same answer as Enable above.
      if (user.status === 'LOCKED') {
        return {
          username: targetUsername, actionTaken: false,
          message: `No action taken — account "${targetUsername}" is locked and cannot sign in. Only an Unlock changes a locked account.`,
        };
      }
      await userService.disable(user.id, ctx, why, inTx);
      return { username: targetUsername, actionTaken: true, message: `Account "${targetUsername}" disabled (was ${user.status}).` };
    }

    case 'FORGOT_PASSWORD': {
      // The same target rule as assertCanProcess (AZ-07): exists, and the approver may manage it.
      const { user, targetUsername } = await loadManageableTarget(data, ctx);
      // 2026-12-02: refused for a LOCKED account and for a company-directory
      // account (also before the signature, in assertCanProcess); resetPassword
      // refuses both again.
      assertNotLocked(user as Parameters<typeof assertNotLocked>[0]);
      await assertNotDirectoryManaged(user as Parameters<typeof assertNotDirectoryManaged>[0]);
      const temporaryPassword = await generateTempPassword();
      await userService.resetPassword(user.id, temporaryPassword, ctx, why, inTx);
      return { username: targetUsername, temporaryPassword, message: `Password reset for "${targetUsername}".` };
    }

    case 'MODIFY_USER': {
      const { user, parsed, targetUsername, field } = await checkModifyUser(data);
      await userService.update(user.id, parsed, ctx, why, inTx);
      return { username: targetUsername, message: `User "${targetUsername}" updated (${field}).` };
    }

    default:
      throw new ValidationError(`Unknown request type: ${request.requestType}`);
  }
}

interface ActionOutcome {
  username?: string;
  temporaryPassword?: string;
  message?: string;
  /**
   * False when the approval was a deliberate no-op — the account was already in
   * the requested state. The request is still APPROVED (the admin did decide),
   * but no user record changed and no account-action audit row was written.
   */
  actionTaken?: boolean;
}

/**
 * Resolve the target user for an account-state request and prove the approver is
 * allowed to manage them — BEFORE any state is read.
 *
 * Ordering matters: `assertCanManageTarget` normally runs inside
 * userService.unlock/enable/disable, but the no-op guards return before those
 * are called. Without this, an ADMIN approving a request against a SUPER_ADMIN
 * would be told "already enabled" — leaking an account state they have no
 * authority over.
 */
async function loadManageableTarget(data: Record<string, any>, ctx: RequestContext) {
  const targetUsername = String(data.username ?? '').trim();
  if (!targetUsername) throw new ValidationError('Request is missing User ID');
  const user = await userRepository.findByUsername(targetUsername);
  if (!user) throw new NotFoundError(`User "${targetUsername}" not found`);
  await assertCanManageTarget(ctx.userRole, (user as any).role);
  return { user: user as any as { id: string; status: string; role: string; authSource: string }, targetUsername };
}

/**
 * The account an approved CREATE_USER request makes. ONE builder for the check before the signature
 * (assertCanProcess, AZ-07) and the approval itself, so the two cannot disagree.
 */
async function newAccountFrom(request: { requesterName: string; requestData: unknown }) {
  const data = (request.requestData ?? {}) as Record<string, any>;
  // Email is optional (no longer mandatory on the contact-admin form).
  const email = String(data.email ?? '').trim();
  const fullName = String(data.fullName ?? request.requesterName).trim();
  const requestedRole = String(data.requestedRole ?? '').trim();
  const department = data.department ? String(data.department).trim() : undefined;
  if (!requestedRole) throw new ValidationError('Request is missing requested role');

  // Username: prefer the requester-supplied User ID (collected on the
  // contact-admin form). Legacy requests submitted before that field
  // existed have no `username` → fall back to an email-derived handle.
  const requestedUsername = String(data.username ?? '').trim();
  let username: string;
  if (requestedUsername) {
    if (requestedUsername.length < 6 || requestedUsername.length > 50) {
      throw new ValidationError('Requested User ID must be 6–50 characters');
    }
    const existing = await userRepository.findByUsername(requestedUsername);
    if (existing) throw new ValidationError(`User ID "${requestedUsername}" is already taken`);
    username = requestedUsername;
  } else {
    username = await generateUniqueUsername(email);
  }
  return { username, fullName, email: email || undefined, department, role: requestedRole };
}

async function generateUniqueUsername(email: string): Promise<string> {
  const base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'user';
  let candidate = base;
  for (let i = 2; i < 200; i++) {
    const existing = await userRepository.findByUsername(candidate);
    if (!existing) return candidate;
    candidate = `${base}${i}`;
  }
  throw new ValidationError('Could not generate a unique User ID — please create the user manually');
}

/**
 * Temporary password for an approved CREATE_USER / UNLOCK / FORGOT_PASSWORD
 * request: the shared generator, at the live policy's minimum length — the same
 * rule as every temporary password issued from the Users pages. This used to be
 * a fixed 14 characters that never read the policy (2026-10-07).
 */
async function generateTempPassword(): Promise<string> {
  const policy = await authRepository.getPasswordPolicyConfig();
  return generatePassword(policy as PasswordGeneratorPolicy);
}

function formatRequestType(type: string): string {
  switch (type) {
    case 'CREATE_USER': return 'Create User';
    case 'MODIFY_USER': return 'Modify User';
    case 'UNLOCK': return 'Unlock Account';
    case 'ENABLE_ACCOUNT': return 'Enable Account';
    case 'DISABLE_ACCOUNT': return 'Disable Account';
    case 'FORGOT_PASSWORD': return 'Forgot Password';
    default: return type;
  }
}
