/** Rows of the branch results report. Pure. */
import { sumBig } from "./rules";

export interface BranchGroup {
  /** Null when the document belongs to no branch. */
  branch: string | null;
  /** An order or return entry (which can belong to a branch). */
  linked: boolean;
  income: bigint;
  expense: bigint;
}

const ONLINE = "Online, phone and wholesale orders";
const OTHER = "Other entries (not linked to a branch)";

/** Branches by name, then orders without one, then all other income and expenses, then the total. */
export function branchTable(groups: readonly BranchGroup[]) {
  const named = groups.filter((g) => g.branch !== null).sort((a, b) => a.branch!.localeCompare(b.branch!));
  const online = groups.filter((g) => g.branch === null && g.linked);
  const other = groups.filter((g) => g.branch === null && !g.linked);
  const row = (label: string, of: readonly BranchGroup[]) => {
    const income = sumBig(of.map((g) => g.income));
    const expense = sumBig(of.map((g) => g.expense));
    return { cells: [label, income, expense, income - expense] };
  };
  return {
    columns: [{ label: "Branch" }, { label: "Income after returns", numeric: true }, { label: "Cost and expenses", numeric: true }, { label: "Result", numeric: true }],
    rows: groups.length
      ? [...named.map((g) => row(g.branch!, [g])), ...(online.length ? [row(ONLINE, online)] : []), ...(other.length ? [row(OTHER, other)] : []), { kind: "total" as const, ...row("Total", groups) }]
      : [],
    notes: [
      "A branch's row is sales, returns and cost of goods of orders sold on its tills. Cost of goods leaves out order lines without a recorded cost.",
      "Rent, salaries and other expenses have no branch in the ledger, so they are in the last row and a branch's result is before them.",
      "Posted entries only, without year-end closing. Not validated by an accountant.",
    ],
    warning: null,
  };
}
