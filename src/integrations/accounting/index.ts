/**
 * External accounting software port. No provider is chosen, so nothing is implemented: always
 * UNCONFIGURED, no network call. Reports are exported as CSV instead.
 */
export interface AccountingEntry {
  reference: string;
  postedOn: string;
  currency: string;
  lines: { account: string; debitMinor: bigint; creditMinor: bigint }[];
}

export interface AccountingPort {
  readonly provider: string;
  readonly requiredEnv: readonly string[];
  state(): { state: "UNCONFIGURED"; reason: string };
  push(entry: AccountingEntry): Promise<{ ok: false; reason: "UNCONFIGURED" }>;
}

const unconfiguredAccounting: AccountingPort = {
  provider: "none",
  requiredEnv: [],
  state: () => ({ state: "UNCONFIGURED", reason: "No accounting software is chosen. Use the finance reports and CSV exports." }),
  push: async () => ({ ok: false, reason: "UNCONFIGURED" }),
};

export function getAccountingPort(): AccountingPort {
  return unconfiguredAccounting;
}
