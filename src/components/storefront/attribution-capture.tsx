"use client";

import { useEffect } from "react";
import { ATTRIBUTION_COOKIE, ATTRIBUTION_MAX_AGE_SECONDS, captureAttribution, serializeAttribution } from "@/modules/attribution/rules";

/** Remembers the campaign link or website that brought the visitor here. Renders nothing. */
export function AttributionCapture() {
  useEffect(() => {
    try {
      const found = captureAttribution(window.location.search, document.referrer, window.location.hostname);
      if (!found) return;
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${ATTRIBUTION_COOKIE}=${encodeURIComponent(serializeAttribution(found))}; Path=/; Max-Age=${ATTRIBUTION_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
    } catch {
      // Cookies may be blocked: shopping works the same without attribution.
    }
  }, []);
  return null;
}
