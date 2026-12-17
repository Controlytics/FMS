import { type FastifyInstance } from 'fastify';
import { enforceReauth, enforceReauthAlways } from '../../lib/reauth-check.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { adminRequestService, requireRequesterRemarks, requireAdminRemarks, ADMIN_REQUEST_REMARKS_MAX } from './admin-request.service.js';
import { prisma } from '../../lib/prisma.js';
import { storedUsername } from '../../lib/username.js';
import { remarkSchemaProp } from '../../lib/remarks.js';
import { rateLimitKeyGenerator } from '../../lib/rate-limit-key.js';

/**
 * G-03 (security audit 2026-12-10, operator "add 10/min"): the public employee
 * lookup returns a real name and role, so with no limit a script read 120
 * employees in 1.8 s. The contact-admin form looks up only when the person
 * presses the button, so 10 a minute per address never stops a person.
 */
export const USER_LOOKUP_RATE_LIMIT = { max: 10, timeWindow: '1 minute' } as const;

/** 'Siva Munnangi' -> 'S*** M*******': first letter of each word, length preserved. */
export function maskFullName(name: string | null | undefined): string | null {
  if (!name) return null;
  return name.trim().split(/\s+/).map((w) => (w.length <= 1 ? w : w[0] + '*'.repeat(w.length - 1))).join(' ');
}

export default async function adminRequestRoutes(app: FastifyInstance) {

  // 1. POST / — Submit a new request (PUBLIC, no auth)
  //
  // 2026-09-02 (operator request): the per-route cap of 5 per 15 minutes was
  // removed. It is keyed by IP (/64 for IPv6), and this deployment is a single
  // LAN behind one address, so the whole site shared ONE budget of 5 requests
  // per quarter-hour — a few operators using the contact-admin page in the same
  // shift locked each other out, and it blocked routine testing.
  //
  // Since 2026-10-10 there is no global limit either (operator decision; app.ts
  // registers the plugin with `global: false`), so this endpoint is unlimited.
  //
  // ⚠️ Accepted risk: this is PUBLIC and unauthenticated, and each accepted
  // request writes an admin_requests row, a hash-chained audit row and a
  // SUPER_ADMIN notification. Anyone who can reach the app can create those
  // without limit. The sibling GET /user-lookup has its own limit again since
  // 2026-12-10 (G-03, 10/min per address): it is the anti-enumeration defence.
  app.post('/', {
    config: {
      skipAuth: true,
    },
    // Audit 2026-09-24 (F11): public endpoint whose `requestData` is stored
    // verbatim — cap it well below the 10 MB global limit.
    bodyLimit: 16 * 1024,
    schema: {
      tags: ['Admin Requests'],
      summary: 'Submit an admin request',
      description: 'Public endpoint for users to submit requests to admin (create user, modify, unlock, forgot password).',
      security: [],
      body: {
        type: 'object',
        // `remarks` is mandatory (2026-12-01) but deliberately NOT in `required`:
        // the trimmed check below is the one rule and gives one error code
        // (REMARKS_REQUIRED) for missing, blank and too short alike.
        required: ['requestType', 'requesterName', 'requesterEmployeeId', 'requestData'],
        properties: {
          requestType: { type: 'string', enum: ['CREATE_USER', 'MODIFY_USER', 'UNLOCK', 'ENABLE_ACCOUNT', 'DISABLE_ACCOUNT', 'FORGOT_PASSWORD'] },
          requesterName: { type: 'string', minLength: 1, maxLength: 100 },
          requesterEmployeeId: { type: 'string', minLength: 1, maxLength: 50 },
          requesterEmail: { type: 'string', format: 'email', maxLength: 100 },
          requestData: { type: 'object', additionalProperties: true },
          remarks: remarkSchemaProp('Why the request is made (required, at least 3 characters). Recorded on the audit row.', ADMIN_REQUEST_REMARKS_MAX),
        },
      },
      response: {
        201: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            requestId: { type: 'string' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const body = req.body as {
      requestType: string;
      requesterName: string;
      requesterEmployeeId?: string;
      requesterEmail?: string;
      requestData: Record<string, unknown>;
      remarks?: string;
    };
    // 2026-12-01: refused before anything is looked up or written.
    requireRequesterRemarks(body.remarks);

    const request = await adminRequestService.create(body);
    return reply.code(201).send({
      success: true,
      message: 'Your request has been submitted. An administrator will review it shortly.',
      requestId: request.id,
    });
  });

  // 1b. GET /user-lookup — Public lookup by employee ID (for contact-admin form).
  // Delta-audit 2026-05-20 / May 16 H1 fix: pre-fix returned distinguishable
  // 200 (with full PII) vs 404 responses — perfect enumeration oracle for
  // an attacker probing the org's directory. Two changes:
  //   1. Response is uniform — always 200 with { exists, username, fullName? }.
  //      No 404, no distinguishable error code.
  //   2. Sensitive fields (email, department, role, status) are dropped.
  //      They were used for FE auto-fill on MODIFY_USER; FE now asks the
  //      operator to type the new values (safer UX too).
  app.get('/user-lookup', {
    config: {
      skipAuth: true,
      // G-03 (2026-12-10): the fourth rate limit (lib/__tests__/rate-limit-policy.test.ts).
      rateLimit: { ...USER_LOOKUP_RATE_LIMIT, keyGenerator: rateLimitKeyGenerator },
    },
    schema: {
      tags: ['Admin Requests'],
      summary: 'Lookup a user by employee ID (username)',
      description: 'Public endpoint used by the contact-admin form to confirm a user exists. Returns minimal info to prevent unauthenticated enumeration of org directory.',
      security: [],
      querystring: {
        type: 'object',
        required: ['username'],
        properties: { username: { type: 'string', minLength: 1, maxLength: 50 } },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            exists: { type: 'boolean' },
            username: { type: 'string' },
            fullName: { type: ['string', 'null'] },
            role: { type: ['string', 'null'] },
            roleDisplayName: { type: ['string', 'null'] },
          },
        },
      },
    },
  }, async (req) => {
    const { username } = req.query as { username: string };
    // The typed Employee ID whatever its case (AUTH-03); `_` / `%` match nothing (lib/username.ts).
    const stored = await storedUsername(prisma, username.trim());
    const user = stored == null ? null : await prisma.user.findUnique({
      where: { username: stored },
      select: { username: true, fullName: true, role: true },
    });
    if (!user) return { exists: false, username: username.trim(), fullName: null, role: null, roleDisplayName: null };
    // 2026-10-01 (operator request): a Modify User request may change ONLY the
    // role, and the form shows the current role beside the new one. This
    // partially reverses the May-16 H1 hardening above — a caller can learn an
    // employee's role. (That decision assumed a rate limit; there was none from
    // 2026-10-10 until G-03 put it back, 2026-12-10.) Deliberately limited to the role:
    // email / department / status stay private. A SUPER_ADMIN's role is never
    // disclosed (SA is hidden from non-SA everywhere else too).
    const isSa = user.role === 'SUPER_ADMIN';
    const roleRow = isSa ? null : await prisma.role.findUnique({ where: { name: user.role }, select: { displayName: true } });
    // Audit 2026-09-04 (Low #3) masked the full name here ('S***** M*******').
    // 2026-10-01 (operator request): the form shows the REAL name again so the
    // person can confirm they picked the right account — a deliberate reversal,
    // rate-limited (G-03). A SUPER_ADMIN's name stays masked, like its role.
    return {
      exists: true,
      username: user.username,
      fullName: isSa ? maskFullName(user.fullName) : user.fullName,
      role: isSa ? null : user.role,
      roleDisplayName: isSa ? null : (roleRow?.displayName ?? user.role),
    };
  });

  // 2. GET / — List all requests (admin only)
  app.get('/', {
    preHandler: [app.requireAnyPermission('ADMIN_REQUEST_APPROVE', 'ADMIN_REQUEST_REJECT')],
    schema: {
      tags: ['Admin Requests'],
      summary: 'List admin requests',
      description: 'List all admin requests. Requires ADMIN_REQUEST_APPROVE or ADMIN_REQUEST_REJECT.',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            data: { type: 'array', items: { type: 'object', additionalProperties: true } },
            pendingCount: { type: 'number' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const { status } = req.query as { status?: string };
    const [data, pendingCount] = await Promise.all([
      adminRequestService.list(status, req.user.role),
      adminRequestService.pendingCount(),
    ]);
    return { data, pendingCount };
  });

  // 3. GET /pending-count — Count pending requests (admin only)
  app.get('/pending-count', {
    preHandler: [app.requireAnyPermission('ADMIN_REQUEST_APPROVE', 'ADMIN_REQUEST_REJECT')],
    schema: {
      tags: ['Admin Requests'],
      summary: 'Count pending admin requests',
      response: {
        200: {
          type: 'object',
          properties: { count: { type: 'number' } },
        },
      },
    },
  }, async () => {
    const count = await adminRequestService.pendingCount();
    return { count };
  });

  // 4. POST /:id/process — Approve or reject a request (admin only, reauth)
  app.post('/:id/process', {
    // 2026-06-30: body-aware gate — approve action requires ADMIN_REQUEST_APPROVE,
    // reject requires ADMIN_REQUEST_REJECT (distinct from the REVIEW/view level).
    // req.body is parsed+validated before preHandler runs; requirePermission 403s
    // (and halts the chain) if the user lacks the action's perm. SUPER_ADMIN bypasses.
    preHandler: [async (req, reply) => {
      const action = (req.body as { action?: string } | undefined)?.action;
      const perm = action === 'reject' ? 'ADMIN_REQUEST_REJECT' : 'ADMIN_REQUEST_APPROVE';
      await app.requirePermission(perm)(req, reply);
    }],
    schema: {
      tags: ['Admin Requests'],
      summary: 'Process (approve/reject) an admin request',
      description: 'Approve or reject a pending admin request. Requires re-authentication.',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid' } },
      },
      body: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['approve', 'reject'] },
          adminRemarks: remarkSchemaProp('Decision remarks (required, at least 3 characters). Recorded on the audit row.', ADMIN_REQUEST_REMARKS_MAX),
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            data: { type: 'object', additionalProperties: true },
            username: { type: 'string' },
            temporaryPassword: { type: 'string' },
            message: { type: 'string' },
            // OQ-19 follow-up (QA 2026-10-19): false when an approval needed no
            // change (account already enabled/disabled). The page reads it at the
            // top level to show "no action was required" instead of a success
            // dialog; without it in the schema Fastify would strip it.
            actionTaken: { type: 'boolean' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // Approval/decision flows require remarks (CLAUDE.md): approve and reject both
    // say why (2026-10-22; only the web page asked before). After the per-action
    // permission gate (preHandler), BEFORE the re-auth gate, so no signature is
    // spent on a decision that will be refused.
    // 2026-12-01 (THE remarks rule): at least 3 characters after trimming (any
    // non-blank text passed before), 400 REMARKS_REQUIRED.
    const { action, adminRemarks } = req.body as { action: 'approve' | 'reject'; adminRemarks?: string };
    const remarks = requireAdminRemarks(adminRemarks);

    // M1 (audit 2026-05-04): use APPROVE_ADMIN_REQUEST instead of CREATE_USER.
    // The admin-request approve/reject flow covers password-reset / unlock /
    // modify-user as well, none of which are user-creation. The dedicated
    // action keeps the audit trail honest about WHICH role action this is.
    //
    // OD-01 (operator decision 2026-10-22): APPROVING a request that changes a
    // user's ROLE is a role change, signed always like PUT /api/users/:id
    // (UPDATE_USER), for every caller. Decided from the STORED request, never
    // from the body. Every other decision stays policy-driven.
    const { id } = req.params as { id: string };
    const ctx = buildContext(req);
    // D03-09 / F-42: every refusal (unknown, already processed, a MODIFY_USER
    // change that is invalid or not allowed) BEFORE the signature.
    const stored = await adminRequestService.assertCanProcess(id, action, ctx);
    const changesRole = action === 'approve' && stored.requestType === 'MODIFY_USER'
      && String((stored.requestData as Record<string, unknown> | null)?.modifyField ?? '').trim() === 'role';
    const { ok } = changesRole
      ? await enforceReauthAlways(['APPROVE_ADMIN_REQUEST', 'UPDATE_USER'], req, reply)
      : await enforceReauth('APPROVE_ADMIN_REQUEST', req, reply);
    if (!ok) return;

    const result = await adminRequestService.process(id, action, remarks, ctx);
    const { username, temporaryPassword, message, ...rest } = result as any;
    return {
      success: true, data: rest,
      ...(username && { username }), ...(temporaryPassword && { temporaryPassword }), ...(message && { message }),
      ...(typeof rest.actionTaken === 'boolean' && { actionTaken: rest.actionTaken }),
    };
  });
}
