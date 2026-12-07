import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { BALANCE_KIND_LABEL, formatDays, type YearBalance } from "@/modules/hr/leave-balance.rules";

/** Leave balances of the current leave year (D-075). Nothing is shown while no leave policy is active. */
export function LeaveBalanceCard({ balances }: { balances: YearBalance[] | null }) {
  if (!balances) return null;
  const year = balances[0]?.year;
  return (
    <Card className="self-start">
      <CardHeader>
        <CardTitle>Leave balance</CardTitle>
        {year ? <CardDescription>Leave year {year.from} to {year.to}. Days available after approved and pending requests.</CardDescription> : null}
      </CardHeader>
      <div className="space-y-4 px-5 pb-5 text-sm">
        {balances.map((b) => (
          <div key={b.kind}>
            <p className="flex justify-between gap-2 font-medium"><span>{BALANCE_KIND_LABEL[b.kind]}</span><span className="tabular-nums">{formatDays(b.available)} days</span></p>
            <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-muted-foreground sm:grid-cols-5">
              <div><dt>Earned</dt><dd className="tabular-nums">{formatDays(b.earned)}</dd></div>
              <div><dt>Carried</dt><dd className="tabular-nums">{formatDays(b.carriedIn)}</dd></div>
              <div><dt>Corrections</dt><dd className="tabular-nums">{formatDays(b.adjusted)}</dd></div>
              <div><dt>Taken</dt><dd className="tabular-nums">{formatDays(b.taken)}</dd></div>
              <div><dt>Pending</dt><dd className="tabular-nums">{formatDays(b.pending)}</dd></div>
            </dl>
          </div>
        ))}
      </div>
    </Card>
  );
}
