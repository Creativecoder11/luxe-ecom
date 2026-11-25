/**
 * Server start-up hook. Node-only work lives in instrumentation-node.ts; the positive
 * NEXT_RUNTIME check lets the bundler drop that import from the Edge build.
 * Skipped under `next dev`: the dev compiler shares the event loop, so the monitor would only
 * report compile pauses, not app code.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production") {
    await import("./instrumentation-node");
  }
}
