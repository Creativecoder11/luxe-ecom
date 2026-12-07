/**
 * Shared gate for courier and payment adapters (D-055, D-057). A network call needs all of:
 *   1. the adapter's credential environment variables,
 *   2. INTEGRATIONS_ENABLED=true,
 *   3. a provider row that is SANDBOX or ACTIVE, passed to the adapter as `IntegrationCall.environment`.
 * The single exception to (3) is `check()`: it is the explicit staff "Check connection" action whose
 * real success is what allows the row to become SANDBOX or ACTIVE.
 */
import { integrationsEnabled, type FetchLike } from "./messaging-http";

export { integrationsEnabled, type FetchLike };

export type ProviderEnvironment = "SANDBOX" | "ACTIVE";
export type StoredProviderStatus = "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED";

/** Passed by services after they read the provider row. Without it an adapter answers UNCONFIGURED. */
export interface IntegrationCall {
  environment: ProviderEnvironment;
  /** Tests inject a fake; production uses the global fetch. */
  fetch?: FetchLike;
}

export type AdapterState = { state: "UNCONFIGURED"; reason: string; missingEnv: string[] } | { state: "CONFIGURED" };

export function missingEnv(names: readonly string[]): string[] {
  return names.filter((name) => !process.env[name]);
}

export function envAdapterState(requiredEnv: readonly string[], fallback: string): AdapterState {
  const missing = missingEnv(requiredEnv);
  if (missing.length) return { state: "UNCONFIGURED", missingEnv: missing, reason: `No API credentials. ${fallback}` };
  if (!integrationsEnabled()) return { state: "UNCONFIGURED", missingEnv: [], reason: `Credentials are set, but integrations are off (INTEGRATIONS_ENABLED). ${fallback}` };
  return { state: "CONFIGURED" };
}

/**
 * The environment a stored status may call, or null. A sandbox never handles real orders, so SANDBOX
 * is ignored when APP_ENV=production.
 */
export function callableEnvironment(status: StoredProviderStatus): ProviderEnvironment | null {
  if (status === "ACTIVE") return "ACTIVE";
  if (status === "SANDBOX" && process.env.APP_ENV !== "production") return "SANDBOX";
  return null;
}

/** 123456 → "1234.56" for provider fields that take a decimal major-unit string (2-digit currencies). */
export function minorToMajorString(minor: number): string {
  const abs = Math.abs(minor);
  return `${minor < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** "1234.5" or 1234.5 → 123450. Null when it is not an amount with at most two decimals (trailing zeros allowed). */
export function majorToMinor(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim().replace(/,/g, "") : "";
  const match = /^(\d{1,12})(?:\.(\d{1,2})0*)?$/.exec(text);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Non-empty string or number at a key of a parsed JSON object, as text. */
export function textField(value: unknown, key: string): string | null {
  if (value === null || typeof value !== "object") return null;
  const found = (value as Record<string, unknown>)[key];
  if (typeof found === "string") return found.trim() || null;
  return typeof found === "number" && Number.isFinite(found) ? String(found) : null;
}

export function objectField(value: unknown, key: string): Record<string, unknown> | null {
  if (value === null || typeof value !== "object") return null;
  const found = (value as Record<string, unknown>)[key];
  return found !== null && typeof found === "object" && !Array.isArray(found) ? (found as Record<string, unknown>) : null;
}

export function arrayField(value: unknown, key: string): unknown[] {
  if (value === null || typeof value !== "object") return [];
  const found = (value as Record<string, unknown>)[key];
  return Array.isArray(found) ? found : [];
}
