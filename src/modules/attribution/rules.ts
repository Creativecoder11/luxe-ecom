/**
 * Campaign attribution (PRD §4): the last campaign link or outside website that brought a visitor here.
 * Only UTM values and the referring host are kept, in a first-party cookie for 30 days.
 * Pure and client-safe.
 */

export const ATTRIBUTION_COOKIE = "ucp_attr";
export const ATTRIBUTION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export interface Attribution {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  /** Host only, never a full address. */
  referrer: string | null;
}

const MAX = 100;

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, MAX);
  return text || null;
}

function host(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.toLowerCase().replace(/^www\./, "").slice(0, MAX) : null;
  } catch {
    return null;
  }
}

/** What this page view says about where the visitor came from; null when it says nothing (direct or internal). */
export function captureAttribution(search: string, referrer: string, ownHost: string): Attribution | null {
  const params = new URLSearchParams(search);
  const utm = { utmSource: clean(params.get("utm_source")), utmMedium: clean(params.get("utm_medium")), utmCampaign: clean(params.get("utm_campaign")) };
  const from = host(referrer);
  const external = from && from !== ownHost.toLowerCase().replace(/^www\./, "") ? from : null;
  if (!utm.utmSource && !utm.utmMedium && !utm.utmCampaign && !external) return null;
  return { ...utm, referrer: external };
}

export function serializeAttribution(a: Attribution): string {
  return JSON.stringify({ s: a.utmSource, m: a.utmMedium, c: a.utmCampaign, r: a.referrer });
}

/** Reads the cookie value (untrusted: the visitor can edit it). */
export function parseAttribution(raw: string | undefined | null): Attribution | null {
  if (!raw || raw.length > 2000) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw.startsWith("%") ? decodeURIComponent(raw) : raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const d = data as Record<string, unknown>;
  const out: Attribution = { utmSource: clean(d.s), utmMedium: clean(d.m), utmCampaign: clean(d.c), referrer: clean(d.r) };
  return out.utmSource || out.utmMedium || out.utmCampaign || out.referrer ? out : null;
}
