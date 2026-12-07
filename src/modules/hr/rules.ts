import type { AttendanceStatus, EmployeeStatus, LeaveStatus } from "@/generated/prisma/enums";

/** HR rules (FR-ERP-01): pure. No payroll and no leave balances: no policy is documented for either. */

type Tone = "neutral" | "info" | "warning" | "success" | "danger";

export const EMPLOYEE_STATUS: Record<EmployeeStatus, { label: string; tone: Tone }> = {
  ACTIVE: { label: "Active", tone: "success" },
  INACTIVE: { label: "Inactive", tone: "neutral" },
};

export const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE", "HALF_DAY", "LEAVE", "HOLIDAY"] as const satisfies readonly AttendanceStatus[];

export const ATTENDANCE_STATUS: Record<AttendanceStatus, { label: string; tone: Tone }> = {
  PRESENT: { label: "Present", tone: "success" },
  ABSENT: { label: "Absent", tone: "danger" },
  LATE: { label: "Late", tone: "warning" },
  HALF_DAY: { label: "Half day", tone: "warning" },
  LEAVE: { label: "On leave", tone: "info" },
  HOLIDAY: { label: "Holiday", tone: "neutral" },
};

export const LEAVE_STATUS: Record<LeaveStatus, { label: string; tone: Tone }> = {
  PENDING: { label: "Pending", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

const LEAVE_NEXT: Readonly<Record<LeaveStatus, readonly LeaveStatus[]>> = { PENDING: ["APPROVED", "REJECTED", "CANCELLED"], APPROVED: [], REJECTED: [], CANCELLED: [] };

export function canMoveLeave(from: LeaveStatus, to: LeaveStatus): boolean {
  return LEAVE_NEXT[from].includes(to);
}

/** A longer leave is entered as several requests; also keeps an approval to a bounded number of rows. */
export const MAX_LEAVE_DAYS = 180;
export const MAX_EXPORT_DAYS = 366;

/** Filter value for employees without a department. */
export const NO_DEPARTMENT = "none";

/** Days are "YYYY-MM-DD", so they compare as text. Both ranges include their end. */
export function rangesOverlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to;
}

/** Whether the employee was employed on a day; blank dates are open-ended. */
export function employedOn(employee: { joinedOn: string | null; leftOn: string | null }, day: string): boolean {
  return (employee.joinedOn === null || employee.joinedOn <= day) && (employee.leftOn === null || employee.leftOn >= day);
}

export function employmentDateError(input: { joinedOn: string; leftOn: string; active: boolean }, today: string): { field: "joinedOn" | "leftOn"; message: string } | null {
  if (input.joinedOn && input.leftOn && input.leftOn < input.joinedOn) return { field: "leftOn", message: "The last day cannot be before the joining date" };
  if (input.active && input.leftOn && input.leftOn < today) return { field: "leftOn", message: "The last day has passed: make the employee inactive" };
  return null;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function timesError(checkIn: string, checkOut: string): string | null {
  if ((checkIn && !TIME.test(checkIn)) || (checkOut && !TIME.test(checkOut))) return "Enter times like 09:30";
  if (checkOut && !checkIn) return "Enter the check-in time too";
  if (checkIn && checkOut && checkOut <= checkIn) return "Check-out must be after check-in";
  return null;
}
