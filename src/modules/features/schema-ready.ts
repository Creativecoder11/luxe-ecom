import "server-only";
import { cache } from "react";
import { orIfTableMissing } from "@/lib/db/missing-table";

/**
 * Whether the Gate 7–10 tables exist. They are created by one migration in one transaction, so one of
 * them (feature_flags) stands for all. Pages made only of new tables show a notice until then.
 */
export const gate7TablesReady = cache(async (): Promise<boolean> =>
  orIfTableMissing(async (client) => {
    await client.featureFlag.findFirst({ select: { moduleKey: true } });
    return true;
  }, false),
);
