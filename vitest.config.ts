import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const alias = {
  "@": fileURLToPath(new URL("./src", import.meta.url)),
  "server-only": fileURLToPath(new URL("./tests/support/empty-module.ts", import.meta.url)),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["tests/support/integration-setup.ts"],
          environment: "node",
          // Root-only in Vitest 5 (ignored here); `test:integration` passes --no-file-parallelism, because
          // every file truncates the same test database.
          fileParallelism: false,
          // Remote test databases (e.g. a Supabase project in another region) add ~250 ms per query;
          // a reset + seed is hundreds of sequential queries.
          testTimeout: 120_000,
          // Setup hooks (reset + business + catalog seed) are hundreds of sequential queries; on the remote
          // test project they exceed 120 s. Individual tests keep the 120 s limit above.
          hookTimeout: 600_000,
        },
      },
    ],
  },
});
