import { z } from "zod";
import type { Permission } from "../workspace-types";

export type Annotations = { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: false };
export const READS: Annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
/** Adds something, or changes only a draft. */
export const ADDS: Annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
/** Changes or removes saved records, so the app should ask the user first. */
export const CHANGES: Annotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

/** Registers a tool, or leaves it out when the user's role does not allow it. */
export type AddTool = <Input extends z.ZodObject>(
  name: string, permission: Permission, annotations: Annotations,
  about: { title: string; description: string; input: Input },
  run: (input: z.infer<Input>) => Promise<unknown>
) => void;

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM.");
export const recordId = z.string().min(1).max(64);
/** A plain decimal, so no figure passes through floating point on the way in. */
export const amount = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, "Use a plain amount such as -1234.50.");
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, "Use a code such as AUD.");
