import type { RecordField } from "@/components/admin/record-form";
import { MAX_LEAVE_DAYS } from "@/modules/hr/rules";

export function leaveFields(): RecordField[] {
  return [
    { kind: "text", name: "leaveType", label: "Kind of leave", placeholder: "e.g. Sick leave", required: true, maxLength: 60, wide: true },
    { kind: "date", name: "startsOn", label: "First day", required: true },
    { kind: "date", name: "endsOn", label: "Last day", required: true, hint: `Up to ${MAX_LEAVE_DAYS} days per request.` },
    { kind: "textarea", name: "reason", label: "Reason", maxLength: 500, wide: true },
  ];
}
