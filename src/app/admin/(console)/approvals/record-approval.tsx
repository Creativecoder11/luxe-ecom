import Link from "next/link";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import type { RecordApprovals } from "@/modules/approvals/records.service";
import { APPROVAL_STATUS, type RecordType } from "@/modules/approvals/rules";
import { applyRequestAction, requestRecordApprovalAction } from "./actions";

interface Props {
  /** null while the module is off: nothing is shown. */
  approvals: RecordApprovals | null;
  type: RecordType;
  id: string;
  /** The record is still undecided, so approval may be requested. */
  ready: boolean;
}

function mayRequest({ approvals, id, ready }: Props): boolean {
  if (!approvals || !ready || approvals.chains.length === 0) return false;
  const latest = approvals.latest.get(id);
  return latest?.status !== "PENDING" && !latest?.notApplied;
}

/** Latest approval of one record, with "request" and "apply". Fits a card or a table cell. */
export function RecordApprovalState(props: Props) {
  const { approvals, type, id } = props;
  if (!approvals) return null;
  const latest = approvals.latest.get(id);
  const blocked = props.ready ? approvals.blocked.get(id) : undefined;
  return (
    <div className="min-w-44 space-y-2 text-sm">
      {blocked ? <p className="text-xs font-medium break-words text-warning">{blocked}</p> : null}
      {latest ? (
        <>
          <p className="flex flex-wrap items-center gap-2">
            {latest.canOpen ? <Link href={`/admin/approvals/${latest.requestId}`} className="font-medium hover:underline">{latest.number}</Link> : <span className="font-medium">{latest.number}</span>}
            <Badge tone={APPROVAL_STATUS[latest.status].tone}>{APPROVAL_STATUS[latest.status].label}</Badge>
            {latest.notApplied ? <Badge tone="danger">Not applied</Badge> : null}
          </p>
          {latest.appliedAt ? <p className="text-xs text-muted-foreground">Carried out {formatDateTime(latest.appliedAt)}</p> : null}
          {latest.rejectionNote ? <p className="text-xs break-words text-muted-foreground">{latest.rejectionNote}</p> : null}
          {latest.notApplied && latest.applyError ? <p className="text-xs break-words text-danger">{latest.applyError}</p> : null}
          {latest.canApply ? (
            <RecordForm
              action={applyRequestAction}
              idPrefix={`apply-${id}`}
              submitLabel="Apply decision"
              pendingLabel="Applying…"
              variant="outline"
              confirm="This carries out the decision on the record."
              fields={[{ kind: "hidden", name: "requestId", value: latest.requestId }]}
            />
          ) : null}
        </>
      ) : null}
      {mayRequest(props) ? (
        <RecordForm
          action={requestRecordApprovalAction}
          idPrefix={`approval-${id}`}
          collapsedLabel={latest ? "Request approval again" : "Request approval"}
          submitLabel="Request approval"
          pendingLabel="Requesting…"
          fields={[
            { kind: "hidden", name: "entityType", value: type },
            { kind: "hidden", name: "entityId", value: id },
            { kind: "select", name: "chainId", label: "Approval chain", required: true, options: [{ value: "", label: "Choose a chain" }, ...approvals.chains.map((c) => ({ value: c.id, label: c.name }))] },
          ]}
        />
      ) : null}
    </div>
  );
}

/** The same in its own card, for a record's page. Hidden when there is nothing to show or do. */
export function RecordApprovalCard(props: Props) {
  if (!props.approvals || (!props.approvals.latest.has(props.id) && !mayRequest(props) && !(props.ready && props.approvals.blocked.has(props.id)))) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Approval</CardTitle></CardHeader>
      <div className="px-5 pb-5"><RecordApprovalState {...props} /></div>
    </Card>
  );
}
