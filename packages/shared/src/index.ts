// Types
export { ROLES, DEFAULT_ROLES, ROLE_HIERARCHY, DEFAULT_ROLE_HIERARCHY, CREATABLE_ROLES, USER_STATUS } from './types/roles.js';
export type { Role, UserStatus, RoleData } from './types/roles.js';

export { AUDIT_ACTIONS, NOT_EMITTED_AUDIT_ACTIONS } from './types/audit-actions.js';
export type { AuditAction } from './types/audit-actions.js';

export { PERMISSIONS, MANAGE_PERMISSION_SUFFIXES, hasEffectivePermission } from './types/permissions.js';
export type { Permission } from './types/permissions.js';

export { PERMISSION_CATEGORIES } from './types/permission-categories.js';
export type { PermissionItem } from './types/permission-categories.js';

export { FEATURE_PRIVILEGES, FEATURE_PRIVILEGE_CATEGORIES, FEATURE_TO_PERMISSION_MAP } from './types/feature-privileges.js';
export type { FeaturePrivilege } from './types/feature-privileges.js';

export { SIDEBAR_ITEMS } from './types/sidebar-items.js';
export type { SidebarItem } from './types/sidebar-items.js';

export { SIDEBAR_PRIVILEGE_MAP, getPrivilegesForSection } from './types/sidebar-privilege-map.js';
export type { SidebarSection } from './types/sidebar-privilege-map.js';

export {
  PERMISSION_TREE,
  deriveFeaturePrivileges,
  deriveFeatureToPermissionMap,
  deriveSidebarPrivilegeMap,
  resolveNodePermissions,
  resolveNodeGate,
  resolveNodeGateRoles,
} from './types/permission-tree.js';
export type { PermissionNode, SidebarGroup } from './types/permission-tree.js';

export { REAUTH_ACTIONS, REAUTH_ACTION_CATEGORIES, REPORT_EXPORT_ACTIONS, stageReauthAction, ALWAYS_REAUTH_ACTIONS, isAlwaysReauth } from './types/reauth-actions.js';
export type { ReauthAction, ReauthActionCategory, ReportExportName } from './types/reauth-actions.js';

export { AUDIT_TEMPLATE_DEFAULTS, AUDIT_TEMPLATE_CATEGORIES, getDefaultTemplates } from './types/audit-templates.js';
export type { AuditTemplateDefinition, AuditTemplateCategory } from './types/audit-templates.js';

export type {
  TapeQuestion,
  TapeStage,
  TapeConnection,
  TapeInstrument,
  TapeCycle,
  TapePinnedProfile,
  TapePinnedEquipmentGroup,
  TapeChecklistProfile,
  TapeChecklistEvent,
  TapeInput,
  ActionKind,
  OperatingRangeMap,
  AdvanceToStageAction,
  SubmitChecklistAction,
  SubmitDryerReadingsAction,
  SetDryerDurationAction,
  BypassStageAction,
  TerminateCycleAction,
  CompleteCycleAction,
  Action,
  ActionTape,
  StaleTapeError,
} from './types/action-tape.js';

// Schemas
export { loginSchema, passwordChangeSchema } from './schemas/auth.js';
export type { LoginInput, PasswordChangeInput } from './schemas/auth.js';

export { createUserSchema, updateUserSchema, resetPasswordSchema, userQuerySchema, bulkDeleteUsersSchema, departmentSchema, isDepartmentValid, DEPARTMENT_MAX, USERNAME_MAX_LENGTH } from './schemas/users.js';
export type { CreateUserInput, UpdateUserInput, ResetPasswordInput, UserQueryInput, BulkDeleteUsersInput } from './schemas/users.js';

export { brandingConfigSchema, passwordPolicySchema, PASSWORD_LENGTH_FLOOR, sessionConfigSchema, datetimeConfigSchema, userIdConfigSchema, auditTemplatesSchema, paginationConfigSchema, offlineCacheConfigSchema, exportLimitConfigSchema, EXPORT_LIMIT_DEFAULT_MAX, EXPORT_LIMIT_DEFAULT_MESSAGE, backupFormatConfigSchema, BACKUP_FORMATS, BACKUP_FORMAT_DEFAULT } from './schemas/config.js';
export type { BackupFormatValue, BackupFormatConfig } from './schemas/config.js';
export type { BrandingConfig, PasswordPolicyConfig, SessionConfig, DatetimeConfig, UserIdConfig, AuditTemplatesConfig, PaginationConfig, OfflineCacheConfig, ExportLimitConfig } from './schemas/config.js';

export { generatePassword } from './password/generate-password.js';
export type { PasswordGeneratorPolicy } from './password/generate-password.js';

export { auditQuerySchema } from './schemas/audit.js';
export type { AuditQueryInput } from './schemas/audit.js';

export { actionReauthConfigSchema } from './schemas/action-reauth.js';
export type { ActionReauthConfig } from './schemas/action-reauth.js';

export {
  ATTRIBUTE_DATA_TYPES, TELEMETRY_DATA_TYPES, RELATIONSHIP_TYPES, IDENTIFIER_TYPES, TEMPLATE_CATEGORIES,
  ASSET_STATUSES, INVERSE_RELATIONSHIP_MAP, CHECKLIST_QUESTION_TYPES,
  createAssetTemplateSchema, createAssetTemplateValidated, updateAssetTemplateSchema,
  createAssetInstanceSchema, updateAssetInstanceSchema,
  createAssetRelationshipSchema, createAssetIdentifierSchema,
  assetQuerySchema, templateQuerySchema,
  SYSTEM_TEMPLATE_KIND_CODES,
} from './schemas/assets.js';
export type {
  CreateAssetTemplateInput, UpdateAssetTemplateInput,
  CreateAssetInstanceInput, UpdateAssetInstanceInput,
  CreateAssetRelationshipInput, CreateAssetIdentifierInput,
  AssetQueryInput, TemplateQueryInput,
  SystemTemplateKindCode,
} from './schemas/assets.js';

// Pipeline executor (Phase 8.4c scaffold; 8.5 fills in guard bodies).
export * from './pipeline-executor/index.js';

// The one remarks / reason rule (operator 2026-12-01): mandatory everywhere, trimmed.
export { REMARK_MIN, CHANGE_REASON_MIN, JUSTIFICATION_MIN, REMARK_MAX, REMARK_MIN_BY_KIND, trimRemark, remarkShortfall, isRemarkValid, remarkRequiredMessage } from './remarks.js';
export type { RemarkKind } from './remarks.js';
// The most items one request may carry in a list (SEC-15, operator 2026-12-14).
export { MAX_LIST_ITEMS, inPieces } from './list-limit.js';
// Who may manage which account (WAPT-07, operator 2026-12-16): Super Admin any; anyone else only a LOWER rank.
export { canManageAccount, ACCOUNT_OUT_OF_REACH_MESSAGE } from './account-management.js';
// The one operating-limit rule of an equipment-group instrument (operator 2026-12-07): both limits are whole
// steps of the least count, because the operator's reading list starts at Operating Min and steps by it.
export { leastCountDecimals, isWholeStepOfLeastCount, operatingLimitStepProblem } from './instrument-steps.js';
