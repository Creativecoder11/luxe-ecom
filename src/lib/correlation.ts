import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { correlationFromHeader, REQUEST_ID_HEADER } from "./correlation-id";

/** One id for everything written by one request or one background job (audit_logs.correlationId, logs). */
const store = new AsyncLocalStorage<string>();

/** Runs background work under its own id (worker events, scheduled jobs). */
export function withCorrelation<T>(work: () => Promise<T>, id: string = randomUUID()): Promise<T> {
  return store.run(id, work);
}

/** The current id; null outside a request or job, e.g. in scripts. Never fails the caller. */
export async function currentCorrelationId(): Promise<string | null> {
  const fromJob = store.getStore();
  if (fromJob) return fromJob;
  try {
    return correlationFromHeader((await headers()).get(REQUEST_ID_HEADER));
  } catch {
    return null;
  }
}
