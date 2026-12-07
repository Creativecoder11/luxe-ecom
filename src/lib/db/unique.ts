import { Prisma } from "@/generated/prisma/client";

type AdapterCause = { constraint?: { index?: string; fields?: string[] }; table?: string };

/**
 * Whether `error` is a unique-key violation (P2002) on exactly this key, and not on another unique key
 * of the same write. With the pg driver adapter the violated index arrives as
 * `meta.driverAdapterError.cause.constraint.index`; when PostgreSQL names no constraint, the key's
 * fields (possibly quoted) and the table come instead. Anything else is not a match, so the caller
 * re-throws it unchanged.
 */
export function isUniqueViolationOn(error: unknown, key: { index: string; table: string; fields: readonly string[] }): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  const cause = (error.meta?.driverAdapterError as { cause?: AdapterCause } | undefined)?.cause;
  const constraint = cause?.constraint;
  if (constraint?.index !== undefined) return constraint.index === key.index;
  if (!constraint?.fields || cause?.table !== key.table) return false;
  const fields = constraint.fields.map((f) => f.replace(/^"|"$/g, ""));
  return fields.length === key.fields.length && fields.every((f, i) => f === key.fields[i]);
}
