import type { RecordField } from "@/components/admin/record-form";
import { dateToDay } from "@/lib/calendar-day";

interface EmployeeValues {
  id: string;
  name: string;
  phoneE164: string | null;
  email: string | null;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  designation: string | null;
  userId: string | null;
  joinedOn: Date | null;
  leftOn: Date | null;
  status: string;
}

/** Fields of the employee form, for a new or an existing employee. */
export function employeeFields(options: { employee?: EmployeeValues; departments: { id: string; name: string; isActive: boolean }[]; staff: { userId: string; label: string }[] }): RecordField[] {
  const e = options.employee;
  const departments = options.departments.filter((d) => d.isActive || d.id === e?.departmentId);
  return [
    ...(e ? [{ kind: "hidden" as const, name: "employeeId", value: e.id }] : []),
    { kind: "text", name: "name", label: "Name", defaultValue: e?.name, required: true, maxLength: 120 },
    { kind: "text", name: "designation", label: "Designation", defaultValue: e?.designation ?? "", maxLength: 80 },
    { kind: "select", name: "departmentId", label: "Department", defaultValue: e?.departmentId ?? "", options: [{ value: "", label: "No department" }, ...departments.map((d) => ({ value: d.id, label: d.isActive ? d.name : `${d.name} (inactive)` }))] },
    { kind: "select", name: "userId", label: "Staff account", hint: "Lets this person see their own attendance and ask for leave.", defaultValue: e?.userId ?? "", options: [{ value: "", label: "Not linked" }, ...options.staff.map((s) => ({ value: s.userId, label: s.label }))] },
    { kind: "tel", name: "phone", label: "Mobile number", defaultValue: e?.phoneE164 ?? "", maxLength: 30 },
    { kind: "email", name: "email", label: "Email", defaultValue: e?.email ?? "", maxLength: 254 },
    { kind: "date", name: "joinedOn", label: "Joined on", defaultValue: e?.joinedOn ? dateToDay(e.joinedOn) : "" },
    { kind: "date", name: "leftOn", label: "Last day", hint: "Blank while employed.", defaultValue: e?.leftOn ? dateToDay(e.leftOn) : "" },
    { kind: "select", name: "status", label: "Status", defaultValue: e?.status ?? "ACTIVE", options: [{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }] },
  ];
}
