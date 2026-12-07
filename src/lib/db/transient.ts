import { Prisma } from "@/generated/prisma/client";

/**
 * Prisma error codes for failures that are about load or connectivity, not the request itself.
 * Retrying the same request later can succeed, so callers show "please try again" instead of a raw error.
 *  - P1001/P1002/P1008/P1017: database unreachable, timed out or closed the connection
 *  - P2024: timed out waiting for a pooled connection
 *  - P2028: interactive transaction could not start within maxWait, or expired
 *  - P2034: write conflict or deadlock; the transaction was rolled back
 */
export const TRANSIENT_DB_ERROR_CODES: ReadonlySet<string> = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2034"]);

/** The Prisma error code when `error` is a transient database failure, otherwise null. */
export function transientDbErrorCode(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError && TRANSIENT_DB_ERROR_CODES.has(error.code)) return error.code;
  if (error instanceof Prisma.PrismaClientInitializationError && error.errorCode && TRANSIENT_DB_ERROR_CODES.has(error.errorCode)) return error.errorCode;
  return null;
}
