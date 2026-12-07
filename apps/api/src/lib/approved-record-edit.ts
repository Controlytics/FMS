/**
 * The ONE reader and the shared refusals of the "editing approved records" setting
 * (operator 2026-12-07, DECISIONS #58; def: modules/config/defs/approved-record-edit.def.ts).
 *
 *   system_config['approved-record-edit'] = { mode: 'NOT_EDITABLE' | 'REAPPROVE' | 'DIRECT' }
 *
 * An absent row or an unknown value is the default REAPPROVE. Used by the three edit paths
 * (filters: PUT /api/hierarchy/filters/:id; PM visits: PUT /api/pm-schedules/entries/:id/edit;
 * replacement rows: PUT /api/replacement-schedules/entries/:id/edit) and served to every signed-in
 * user by GET /api/config/approved-record-edit/current, so the pages and the API cannot differ.
 */
import { prisma } from './prisma.js';
import { AppError } from './errors.js';

export const APPROVED_RECORD_EDIT_KEY = 'approved-record-edit';
export type ApprovedRecordEditMode = 'NOT_EDITABLE' | 'REAPPROVE' | 'DIRECT';
const MODES: ReadonlySet<string> = new Set(['NOT_EDITABLE', 'REAPPROVE', 'DIRECT']);

/** Pure: a stored value → the mode every caller sees (absent / unknown = REAPPROVE). */
export function parseApprovedRecordEditMode(v: unknown): ApprovedRecordEditMode {
  const mode = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>).mode : undefined;
  return typeof mode === 'string' && MODES.has(mode) ? (mode as ApprovedRecordEditMode) : 'REAPPROVE';
}

export async function getApprovedRecordEditMode(): Promise<ApprovedRecordEditMode> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: APPROVED_RECORD_EDIT_KEY } });
  return parseApprovedRecordEditMode(row?.configValue);
}

/** 409 when approved records may not be edited at all. Called before the signature. */
export function assertApprovedRecordEditable(mode: ApprovedRecordEditMode): void {
  if (mode === 'NOT_EDITABLE') {
    throw new AppError(409, 'APPROVED_RECORD_NOT_EDITABLE', 'This record is approved, and approved records cannot be edited.');
  }
}

/** The refusal for a record that already has work done on it (operator: "block them"). */
export function approvedRecordWorkDoneError(detail?: string): AppError {
  return new AppError(409, 'APPROVED_RECORD_WORK_DONE',
    `This record cannot be edited: work has already been done on it${detail ? ` (${detail})` : ''}.`);
}
