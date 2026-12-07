import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Static CSP (no nonces) so routes can keep prerendered static shells under Cache Components.
// Next.js hydration needs inline scripts, hence 'unsafe-inline' for script-src.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Product videos (src/modules/catalog/video.ts builds embed URLs only for these hosts).
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.dailymotion.com",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  ...(isDev
    ? []
    : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // harfbuzzjs loads its .wasm file from its own folder, so it must not be bundled (invoice PDFs, D-083).
  serverExternalPackages: ["pino", "harfbuzzjs"],
  experimental: {
    agentUpgrade: "security",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    // Product and banner uploads are served by /media; the image CDN resizes them and serves WebP.
    localPatterns: [{ pathname: "/media/**", search: "" }],
    // Media keys are random and never reused, so optimized copies can be cached for a year.
    minimumCacheTTL: 31_536_000,
  },
  outputFileTracingIncludes: {
    "/media/**": ["./storage/uploads/**/*"],
    // Fonts read at run time by the invoice PDF route (D-083).
    "/admin/invoices/**": ["./assets/fonts/**/*"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Stored uploads are never rendered as documents: a later rule overrides the CSP for /media.
      { source: "/media/:path*", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; sandbox" }] },
    ];
  },
};

export default nextConfig;
