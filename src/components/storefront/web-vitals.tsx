"use client";

import { useReportWebVitals } from "next/web-vitals";
import { VITAL_NAMES } from "@/modules/vitals/names";

type Report = Parameters<typeof useReportWebVitals>[0];

/** Stable reference: a new function would report earlier metrics again. */
const report: Report = (metric) => {
  if (process.env.NODE_ENV !== "production" || !(VITAL_NAMES as readonly string[]).includes(metric.name)) return;
  const body = JSON.stringify({ name: metric.name, value: metric.value, rating: metric.rating, path: window.location.pathname.slice(0, 300) });
  try {
    if (!navigator.sendBeacon?.("/api/vitals", body)) void fetch("/api/vitals", { method: "POST", body, keepalive: true }).catch(() => undefined);
  } catch {
    // Measuring must never affect the page.
  }
};

export function WebVitals() {
  useReportWebVitals(report);
  return null;
}
