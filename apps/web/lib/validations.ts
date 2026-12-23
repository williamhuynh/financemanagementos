import { z } from "zod";
import { COLUMN_TYPES } from "./imports/types";

/**
 * Centralized Zod schemas for API request validation.
 *
 * Every API route should validate its input using one of these schemas
 * before processing. Use `safeParse()` and return 400 on failure.
 */

// ─── Helpers ─────────────────────────────────────────────────

const trimmedString = z.string().trim();
const yearMonthPattern = /^\d{4}-\d{2}$/;
const maxPayloadItems = 5000; // Appwrite Query.limit() cap

// ─── Auth ────────────────────────────────────────────────────

export const LoginSchema = z.object({
  email: trimmedString.min(1, "Email is required").email("Invalid email"),
  password: z.string().min(1, "Password is required").max(256),
});

export const SignupSchema = z.object({
  name: trimmedString.min(1, "Name is required").max(128),
  email: trimmedString.min(1, "Email is required").email("Invalid email"),
  password: z.string().min(8, "Password must be at least 8 characters").max(256),
});

export const ForgotPasswordSchema = z.object({
  email: trimmedString.min(1, "Email is required").email("Invalid email"),
});

export const ResetPasswordSchema = z.object({
  userId: z.string().min(1),
  secret: z.string().min(1),
  password: z.string().min(8).max(256),
});

export const VerifyEmailSchema = z.object({
  action: z.enum(["send", "confirm"]),
  userId: z.string().optional(),
  secret: z.string().optional(),
});

export const UpdateNameSchema = z.object({
  name: trimmedString.min(1, "Name is required").max(128),
});

export const UpdateEmailSchema = z.object({
  email: trimmedString.min(1, "Email is required").email("Invalid email"),
  password: z.string().min(1, "Password is required").max(256),
});

export const UpdatePasswordSchema = z.object({
  password: z.string().min(8, "Password must be at least 8 characters").max(256),
  oldPassword: z.string().min(8, "Current password must be at least 8 characters").max(256),
});

// ─── Categories ──────────────────────────────────────────────

export const CategoryCreateSchema = z.object({
  name: trimmedString.min(1, "Category name is required").max(100),
  group: z.enum(["income", "expense"]).optional().default("expense"),
  color: trimmedString.max(20).optional().default(""),
});

export const CategoryUpdateSchema = z.object({
  name: trimmedString.min(1).max(100).optional(),
  group: z.enum(["income", "expense"]).optional(),
  color: trimmedString.max(20).optional(),
});

export const CategoryDeleteSchema = z.object({
  remap_to: trimmedString.min(1, "remap_to category is required"),
});

// ─── Transactions ────────────────────────────────────────────

export const TransactionUpdateSchema = z.object({
  category: trimmedString.max(100).optional(),
  is_transfer: z.boolean().optional(),
});

export const TransactionCreateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}/, "Date must be in YYYY-MM-DD format"),
  amount: z.number().finite().refine(val => val !== 0, "Amount cannot be zero"),
  account_name: trimmedString.min(1, "Account is required").max(200),
  category_name: trimmedString.max(100).optional(),
  description: trimmedString.max(1000).optional(),
  currency: trimmedString.max(10).optional(),
  notes: trimmedString.max(500).optional(),
});

// ─── Assets ──────────────────────────────────────────────────

export const AssetCreateSchema = z.object({
  name: trimmedString.min(1, "Asset name is required").max(200),
  type: trimmedString.min(1, "Asset type is required").max(100),
  owner: trimmedString.max(100).optional(),
  currency: trimmedString.max(10).optional(),
});

export const AssetUpdateSchema = z.object({
  name: trimmedString.min(1).max(200).optional(),
  type: trimmedString.max(100).optional(),
  owner: trimmedString.max(100).optional(),
  currency: trimmedString.max(10).optional(),
  status: z.enum(["active", "disposed"]).optional(),
  disposedAt: trimmedString.optional(),
});

const AssetValueItemSchema = z.object({
  assetId: z.string().optional(),
  assetName: trimmedString.min(1).max(200),
  assetType: trimmedString.min(1).max(100),
  value: z.number().finite(),
  currency: trimmedString.max(10).optional(),
  source: trimmedString.max(100).optional(),
  notes: trimmedString.max(500).optional(),
});

export const AssetValuesCreateSchema = z.object({
  recordedAt: trimmedString.optional(),
  items: z.array(AssetValueItemSchema).min(1).max(maxPayloadItems),
});

// ─── Imports ─────────────────────────────────────────────────

const ImportRowSchema = z.object({
  date: z.string().optional(),
  description: z.string().max(1000).optional(),
  amount: z.string().max(50).optional(),
  account: z.string().max(200).optional(),
  category: z.string().max(100).optional(),
  currency: z.string().max(10).optional(),
});

export const ImportCreateSchema = z.object({
  sourceName: trimmedString.max(200).optional(),
  fileName: trimmedString.max(500).optional(),
  rows: z.array(ImportRowSchema).min(1).max(maxPayloadItems),
  sourceAccount: trimmedString.max(200).optional(),
  sourceOwner: trimmedString.max(200).optional(),
});

// ─── Import Drafts ───────────────────────────────────────────

export const ImportColumnsSchema = z.record(z.string().max(500), z.enum(COLUMN_TYPES));

export const ImportDraftUpdateSchema = z.object({
  fileId: trimmedString.min(1).max(36),
  account: trimmedString.min(1, "Account is required").max(120).optional(),
  owner: trimmedString.min(1).max(40).optional(),
  /** Answers "are positive amounts money in or money out?" */
  positiveMeans: z.enum(["in", "out"]).optional(),
  /** Swap money in and money out for the whole file. */
  swapSign: z.literal(true).optional(),
  rows: z.array(z.object({
    index: z.number().int().min(0),
    include: z.boolean().optional(),
    category: trimmedString.min(1).max(80).optional(),
  })).min(1).max(maxPayloadItems).optional(),
  /** Corrections to a screenshot's balances. An empty assetId means "don't save this". */
  balances: z.array(z.object({
    index: z.number().int().min(0),
    assetId: trimmedString.max(64).optional(),
    amount: trimmedString.min(1).max(30).optional(),
    currency: trimmedString.regex(/^[A-Z]{3}$/).optional(),
    date: trimmedString.max(10).optional(),
  })).min(1).max(100).optional(),
});

export const ImportDraftCommitSchema = z.object({ approval: z.string().max(64) });

// ─── Connected apps ─────────────────────────────────────────

/** `query` is the sign-in page's own query string, as the app sent it. */
export const ConnectorApprovalSchema = z.object({ query: z.string().max(8000), workspaceId: z.string().max(64) });

// ─── Import Presets ──────────────────────────────────────────

const MappingKeySchema = z.enum([
  "ignore", "date", "description", "amount",
  "debit", "credit", "account", "category", "currency",
]);

export const ImportPresetCreateSchema = z.object({
  name: trimmedString.min(1, "Preset name is required").max(200),
  headerMap: z.record(z.string(), MappingKeySchema),
  invertAmount: z.boolean().optional().default(false),
});

// ─── Cash Logs ───────────────────────────────────────────────

export const CashLogCreateSchema = z.object({
  text: trimmedString.min(1, "Text is required").max(5000),
  date: trimmedString.optional(),
  isIncome: z.boolean().optional(),
});

export const CashLogUpdateSchema = z.object({
  text: trimmedString.max(5000).optional(),
  date: trimmedString.optional(),
  isIncome: z.boolean().optional(),
  status: z.string().optional(),
  parsedItems: z.array(z.unknown()).optional(),
});

export const CashLogProcessSchema = z.object({
  logIds: z.array(z.string().min(1)).min(1).max(100),
  categories: z.array(z.string().min(1)).min(1).max(500),
});

const ParsedItemSchema = z.object({
  description: z.string().max(500),
  amount: z.number().finite(),
  category: z.string().max(100),
  confidence: z.number().min(0).max(1).optional(),
});

const ProcessedGroupSchema = z.object({
  logId: z.string().min(1),
  items: z.array(ParsedItemSchema).min(1).max(100),
});

export const CashLogCommitSchema = z.object({
  processed: z.array(ProcessedGroupSchema).min(1).max(100),
});

// ─── Transfer Pairs ──────────────────────────────────────────

export const TransferPairCreateSchema = z.object({
  fromId: z.string().min(1, "fromId is required"),
  toId: z.string().min(1, "toId is required"),
});

// ─── Workspaces ──────────────────────────────────────────────

export const WorkspaceCreateSchema = z.object({
  name: trimmedString.min(1, "Workspace name is required").max(100),
  currency: trimmedString.max(10).optional().default("AUD"),
});

export const WorkspaceSwitchSchema = z.object({
  workspaceId: z.string().min(1, "Workspace ID is required"),
});

// ─── Invitations ─────────────────────────────────────────────

export const InvitationCreateSchema = z.object({
  email: trimmedString.min(1, "Email is required").email("Invalid email"),
  role: z.enum(["admin", "editor", "viewer"]),
});

export const InvitationAcceptSchema = z.object({
  token: z.string().min(1, "Token is required"),
});

// ─── Monthly Close ───────────────────────────────────────────

export const MonthlyCloseCreateSchema = z.object({
  month: trimmedString.regex(yearMonthPattern, "Month must be YYYY-MM format"),
  notes: trimmedString.max(1000).optional(),
});

export const MonthlyCloseReopenSchema = z.object({
  month: trimmedString.regex(yearMonthPattern, "Month must be YYYY-MM format"),
  notes: trimmedString.max(1000).optional(),
});

// ─── Suggest Mapping ─────────────────────────────────────────

const RecentMappingSchema = z.object({
  headers: z.array(z.string()),
  mapping: z.record(z.string(), MappingKeySchema),
  invertAmount: z.boolean().optional(),
});

export const SuggestMappingSchema = z.object({
  headers: z.array(z.string().max(200)).min(1).max(200),
  sampleRows: z.array(z.array(z.string().max(500))).max(10).optional(),
  recentMappings: z.array(RecentMappingSchema).max(10).optional(),
});

// ─── Utility ─────────────────────────────────────────────────

/**
 * Helper to validate request JSON body against a Zod schema.
 *
 * Usage pattern:
 *   const v = validateBody(Schema, body);
 *   if (!v.success) return NextResponse.json({ error: v.error }, { status: 400 });
 *   const { field1, field2 } = v.data;
 */
export function validateBody<T>(
  schema: z.ZodSchema<T>,
  body: unknown
): { success: true; data: T; error: null } | { success: false; data: null; error: string } {
  const result = schema.safeParse(body);
  if (result.success) {
    return { success: true, data: result.data, error: null };
  }
  const firstIssue = result.error.issues[0];
  const path = firstIssue?.path.length ? `${firstIssue.path.join(".")}: ` : "";
  return { success: false, data: null, error: `${path}${firstIssue?.message ?? "Invalid input"}` };
}
