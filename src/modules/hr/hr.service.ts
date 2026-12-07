import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { addDays, businessToday, dateToDay, dayCount, dayToDate, dhakaInstant, dhakaTime, eachDay } from "@/lib/calendar-day";
import { toCsv } from "@/lib/csv";
import { optionalDay, requiredDay } from "@/lib/day-schema";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { approvalRequired, assertApprovedTx } from "@/modules/approvals/requirement";
import { recordAudit } from "@/modules/audit/service";
import { maskEmail } from "@/modules/crm/rules";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import type { Permission } from "@/modules/identity/permissions";
import { POLICIES } from "@/modules/policies/rules";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { BALANCE_KINDS, balanceKindOf, balanceRefusal, leaveBalance, leaveYearOf, type LeaveFacts, type LeavePolicy, type YearBalance } from "./leave-balance.rules";
import { ATTENDANCE_STATUS, ATTENDANCE_STATUSES, employedOn, employmentDateError, MAX_EXPORT_DAYS, MAX_LEAVE_DAYS, NO_DEPARTMENT, rangesOverlap, timesError } from "./rules";

type Tx = Prisma.TransactionClient;

export const HR_PAGE_SIZE = 50;

/** Any one of the permissions, and the module switched on. */
async function allow(actor: StaffActor, ...anyOf: [Permission, ...Permission[]]) {
  if (!anyOf.some((p) => can(actor, p))) throw new ForbiddenError(anyOf[0]);
  await assertModuleEnabled(actor.businessId, "hr");
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

const day = (d: Date | null) => (d ? dateToDay(d) : null);
const dateOrNull = (value: string) => (value ? dayToDate(value) : null);

// ---------- Departments ----------

const departmentSchema = z.object({ name: z.string().trim().min(2, "Enter the department name").max(80), isActive: z.boolean() });

export async function listDepartments(actor: StaffActor) {
  await allow(actor, "hr.view", "hr.manage");
  return db.department.findMany({ where: { businessId: actor.businessId }, orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { _count: { select: { employees: true } } } });
}

export async function saveDepartment(actor: StaffActor, id: string | null, raw: unknown) {
  await allow(actor, "hr.manage");
  const input = departmentSchema.parse(raw);
  try {
    await db.$transaction(async (tx) => {
      const before = id ? await tx.department.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true, name: true, isActive: true } }) : null;
      if (id && !before) throw new NotFoundError("Department");
      const clash = await tx.department.findFirst({ where: { businessId: actor.businessId, name: { equals: input.name, mode: "insensitive" }, ...(before ? { id: { not: before.id } } : {}) }, select: { id: true } });
      if (clash) throw new ValidationError("A department with this name already exists.", { name: "Already in use" });
      const saved = before ? await tx.department.update({ where: { id: before.id }, data: input }) : await tx.department.create({ data: { ...input, businessId: actor.businessId } });
      await recordAudit(tx, actor, { action: before ? "department.updated" : "department.created", entityType: "Department", entityId: saved.id, before: before ?? undefined, after: input });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A department with this name already exists.", { name: "Already in use" });
    throw error;
  }
}

// ---------- Employees ----------

const employeeSchema = z.object({
  name: z.string().trim().min(2, "Enter the employee's name").max(120),
  phone: z.string().trim().max(30).optional().default(""),
  email: z.union([z.literal(""), z.email("Enter a valid email").max(254)]).optional().default(""),
  departmentId: z.string().trim().optional().default(""),
  designation: z.string().trim().max(80).optional().default(""),
  userId: z.string().trim().optional().default(""),
  joinedOn: optionalDay(),
  leftOn: optionalDay(),
  status: z.enum(["ACTIVE", "INACTIVE"]),
});

/** Contact details are complete for hr.manage and masked for everyone else. */
function maskContacts<T extends { phoneE164: string | null; email: string | null }>(actor: StaffActor, employee: T): T {
  if (can(actor, "hr.manage")) return employee;
  return { ...employee, phoneE164: employee.phoneE164 ? maskPhone(employee.phoneE164) : null, email: employee.email ? maskEmail(employee.email) : null };
}

export async function listEmployees(actor: StaffActor, filters: { q?: string; departmentId?: string; status?: string; page?: number }) {
  await allow(actor, "hr.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.EmployeeWhereInput = {
    businessId: actor.businessId,
    ...departmentWhere(filters.departmentId),
    ...(filters.status === "ACTIVE" || filters.status === "INACTIVE" ? { status: filters.status } : {}),
    ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { code: { contains: q, mode: "insensitive" } }, { designation: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.employee.findMany({ where, orderBy: [{ status: "asc" }, { name: "asc" }, { id: "asc" }], skip: (page - 1) * HR_PAGE_SIZE, take: HR_PAGE_SIZE, include: { department: { select: { name: true } } } }),
    db.employee.count({ where }),
  ]);
  return { rows: rows.map((e) => maskContacts(actor, e)), total, page, pageCount: Math.max(1, Math.ceil(total / HR_PAGE_SIZE)) };
}

export async function getEmployee(actor: StaffActor, id: string) {
  await allow(actor, "hr.view");
  const employee = await db.employee.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      department: { select: { id: true, name: true } },
      user: { select: { id: true, name: true } },
      attendances: { orderBy: { day: "desc" }, take: 31 },
      leaveRequests: { orderBy: { createdAt: "desc" }, take: 20 },
    },
  });
  if (!employee) throw new NotFoundError("Employee");
  return maskContacts(actor, employee);
}

/** Staff accounts that can be linked: not linked to another employee. */
export async function listLinkableStaff(actor: StaffActor, employeeId?: string) {
  await allow(actor, "hr.manage");
  const staff = await db.staffMember.findMany({
    where: { businessId: actor.businessId, OR: [{ user: { employee: { is: null } } }, ...(employeeId ? [{ user: { employee: { is: { id: employeeId } } } }] : [])] },
    orderBy: { user: { name: "asc" } },
    select: { userId: true, status: true, user: { select: { name: true } }, role: { select: { name: true } } },
  });
  return staff.map((s) => ({ userId: s.userId, label: `${s.user.name} (${s.role.name}${s.status === "ACTIVE" ? "" : ", suspended"})` }));
}

export async function saveEmployee(actor: StaffActor, id: string | null, raw: unknown) {
  await allow(actor, "hr.manage");
  const input = employeeSchema.parse(raw);
  const dateError = employmentDateError({ joinedOn: input.joinedOn, leftOn: input.leftOn, active: input.status === "ACTIVE" }, businessToday());
  if (dateError) throw new ValidationError(`${dateError.message}.`, { [dateError.field]: dateError.message });
  let phoneE164: string | null = null;
  if (input.phone) {
    const parsed = normalizeBdMobile(input.phone);
    if (!parsed.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
    phoneE164 = parsed.e164;
  }
  try {
    return await db.$transaction(async (tx) => {
      const before = id ? await tx.employee.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !before) throw new NotFoundError("Employee");
      // Otherwise someone could unlink their own record, approve their own leave and link it again.
      if (before && before.userId === actor.userId && input.userId !== actor.userId) throw new DomainError("Ask another HR manager to change the staff account linked to your own record.", "OWN_RECORD");
      if (input.departmentId && input.departmentId !== before?.departmentId) {
        const department = await tx.department.findFirst({ where: { id: input.departmentId, businessId: actor.businessId, isActive: true }, select: { id: true } });
        if (!department) throw new ValidationError("Choose an active department.", { departmentId: "Choose an active department" });
      }
      if (input.userId && input.userId !== before?.userId) {
        const staff = await tx.staffMember.findFirst({ where: { userId: input.userId, businessId: actor.businessId }, select: { id: true } });
        if (!staff) throw new ValidationError("Choose a staff account of this business.", { userId: "Choose a staff account" });
      }
      const data = {
        name: input.name,
        phoneE164,
        email: input.email || null,
        departmentId: input.departmentId || null,
        designation: input.designation || null,
        userId: input.userId || null,
        joinedOn: dateOrNull(input.joinedOn),
        leftOn: dateOrNull(input.leftOn),
        status: input.status,
      };
      const saved = before
        ? await tx.employee.update({ where: { id: before.id }, data })
        : await tx.employee.create({ data: { ...data, businessId: actor.businessId, code: formatDocumentNumber("EMP", await nextSequenceValue(tx, actor.businessId, "EMPLOYEE")) } });
      await recordAudit(tx, actor, { action: before ? "employee.updated" : "employee.created", entityType: "Employee", entityId: saved.id, before: before ?? undefined, after: { code: saved.code, ...data } });
      return { id: saved.id, code: saved.code };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("This staff account is already linked to another employee.", { userId: "Already linked" });
    throw error;
  }
}

// ---------- Attendance ----------

function departmentWhere(departmentId: string | undefined): Prisma.EmployeeWhereInput {
  if (!departmentId) return {};
  return { departmentId: departmentId === NO_DEPARTMENT ? null : departmentId };
}

/** One row per employee who was employed on that day, plus anyone who already has a row. */
export async function getAttendanceSheet(actor: StaffActor, options: { day: string; departmentId?: string }) {
  await allow(actor, "hr.view", "hr.manage");
  const employees = await db.employee.findMany({
    where: { businessId: actor.businessId, ...departmentWhere(options.departmentId) },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, code: true, name: true, status: true, joinedOn: true, leftOn: true, department: { select: { name: true } }, attendances: { where: { day: dayToDate(options.day) } } },
  });
  return employees
    .filter((e) => e.attendances.length > 0 || (employedOn({ joinedOn: day(e.joinedOn), leftOn: day(e.leftOn) }, options.day) && (e.status === "ACTIVE" || e.leftOn !== null)))
    .map((e) => {
      const a = e.attendances[0];
      return {
        employeeId: e.id,
        code: e.code,
        name: e.name,
        department: e.department?.name ?? null,
        status: a?.status ?? null,
        checkIn: a?.checkIn ? dhakaTime(a.checkIn) : "",
        checkOut: a?.checkOut ? dhakaTime(a.checkOut) : "",
        note: a?.note ?? "",
        version: a ? a.updatedAt.toISOString() : "",
      };
    });
}

const sheetSchema = z.object({
  day: requiredDay(),
  rows: z
    .array(
      z.object({
        employeeId: z.string().min(1),
        status: z.enum(ATTENDANCE_STATUSES),
        checkIn: z.string().trim().max(5).default(""),
        checkOut: z.string().trim().max(5).default(""),
        note: z.string().trim().max(200).default(""),
        /** updatedAt of the row the form was filled from; "" for a new row. */
        version: z.string().max(40).default(""),
      }),
    )
    .min(1, "Change at least one row first")
    .max(500),
});

/** Saves the changed rows of one day. A changed existing row is a correction, audited with before and after. */
export async function saveAttendanceSheet(actor: StaffActor, raw: unknown) {
  await allow(actor, "hr.manage");
  const input = sheetSchema.parse(raw);
  if (input.day > businessToday()) throw new ValidationError("Attendance cannot be recorded for a future date.");
  const ids = input.rows.map((r) => r.employeeId);
  if (new Set(ids).size !== ids.length) throw new ValidationError("Each employee can appear once.");
  const errors: Record<string, string> = {};
  for (const row of input.rows) {
    const problem = timesError(row.checkIn, row.checkOut);
    if (problem) errors[row.employeeId] = problem;
  }
  if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted rows.", errors);
  const onDay = dayToDate(input.day);
  const conflict = "Someone else changed this sheet. Reload the page and try again.";
  try {
    return await db.$transaction(async (tx) => {
      const employees = await tx.employee.findMany({ where: { id: { in: ids }, businessId: actor.businessId }, select: { id: true, code: true, userId: true, joinedOn: true, leftOn: true, attendances: { where: { day: onDay } } } });
      if (employees.length !== ids.length) throw new NotFoundError("Employee");
      const own = employees.find((e) => e.userId === actor.userId);
      if (own) throw new ValidationError("Ask another HR manager to record your own attendance.", { [own.id]: "Your own attendance" });
      const created: { code: string; status: string }[] = [];
      let corrected = 0;
      for (const row of input.rows) {
        const employee = employees.find((e) => e.id === row.employeeId)!;
        const before = employee.attendances[0] ?? null;
        if ((before ? before.updatedAt.toISOString() : "") !== row.version) throw new ConflictError(conflict);
        if (!before && !employedOn({ joinedOn: day(employee.joinedOn), leftOn: day(employee.leftOn) }, input.day)) throw new ValidationError(`${employee.code} was not employed on this date.`, { [row.employeeId]: "Not employed on this date" });
        const data = {
          status: row.status,
          checkIn: row.checkIn ? dhakaInstant(input.day, row.checkIn) : null,
          checkOut: row.checkOut ? dhakaInstant(input.day, row.checkOut) : null,
          note: row.note || null,
          recordedById: actor.userId,
        };
        if (!before) {
          await tx.attendance.create({ data: { ...data, businessId: actor.businessId, employeeId: employee.id, day: onDay } });
          created.push({ code: employee.code, status: row.status });
          continue;
        }
        const updated = await tx.attendance.updateMany({ where: { id: before.id, updatedAt: before.updatedAt }, data });
        if (updated.count !== 1) throw new ConflictError(conflict);
        corrected += 1;
        await recordAudit(tx, actor, {
          action: "attendance.corrected",
          entityType: "Attendance",
          entityId: before.id,
          before: { employee: employee.code, day: input.day, status: before.status, checkIn: before.checkIn, checkOut: before.checkOut, note: before.note, recordedById: before.recordedById },
          after: { employee: employee.code, day: input.day, ...data },
        });
      }
      if (created.length) await recordAudit(tx, actor, { action: "attendance.recorded", entityType: "Attendance", entityId: input.day, after: { day: input.day, rows: created } });
      return { created: created.length, corrected };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(conflict);
    throw error;
  }
}

const exportSchema = z.object({ from: requiredDay(), to: requiredDay(), departmentId: z.string().optional() });

/** Formula-safe CSV (src/lib/csv.ts). No contact details. */
export async function exportAttendanceCsv(actor: StaffActor, raw: unknown) {
  await allow(actor, "hr.view");
  assertCan(actor, "reports.export");
  const input = exportSchema.parse(raw);
  const length = dayCount(input.from, input.to);
  if (length < 1 || length > MAX_EXPORT_DAYS) throw new ValidationError(`Choose a range of 1 to ${MAX_EXPORT_DAYS} days.`);
  const rows = await db.attendance.findMany({
    where: { businessId: actor.businessId, day: { gte: dayToDate(input.from), lte: dayToDate(input.to) }, ...(input.departmentId ? { employee: departmentWhere(input.departmentId) } : {}) },
    orderBy: [{ day: "asc" }, { employee: { code: "asc" } }],
    include: { employee: { select: { code: true, name: true, designation: true, department: { select: { name: true } } } } },
  });
  const csv = toCsv(rows, [
    { header: "date", value: (r) => dateToDay(r.day) },
    { header: "employee_code", value: (r) => r.employee.code },
    { header: "employee", value: (r) => r.employee.name },
    { header: "department", value: (r) => r.employee.department?.name ?? "" },
    { header: "designation", value: (r) => r.employee.designation ?? "" },
    { header: "status", value: (r) => ATTENDANCE_STATUS[r.status].label },
    { header: "check_in", value: (r) => (r.checkIn ? dhakaTime(r.checkIn) : "") },
    { header: "check_out", value: (r) => (r.checkOut ? dhakaTime(r.checkOut) : "") },
    { header: "note", value: (r) => r.note ?? "" },
  ]);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "attendance.exported", entityType: "Attendance", after: { from: input.from, to: input.to, department: input.departmentId ?? null, rows: rows.length } }));
  return { csv, rowCount: rows.length };
}

// ---------- Leave ----------

const leaveSchema = z.object({
  leaveType: z.string().trim().min(2, "Enter the kind of leave").max(60),
  startsOn: requiredDay("Choose the first day"),
  endsOn: requiredDay("Choose the last day"),
  reason: z.string().trim().max(500).optional().default(""),
});

type LeaveInput = z.output<typeof leaveSchema>;

// ---------- Leave balances (P14.2, D-075) ----------

/** The owner's leave policy once switched on and started; null keeps the earlier behaviour (no balance). */
async function activeLeavePolicy(businessId: string): Promise<LeavePolicy | null> {
  const row = await orIfTableMissing((client) => client.businessPolicy.findFirst({ where: { businessId, key: "leave", enabled: true }, select: { config: true } }), null);
  const parsed = row ? POLICIES.leave.schema.safeParse(row.config) : null;
  if (!parsed?.success) return null;
  const policy = parsed.data as unknown as LeavePolicy;
  return policy.effectiveFrom <= businessToday() ? policy : null;
}

type BalanceClient = Pick<Tx, "leaveRequest" | "leaveAdjustment">;

async function leaveFactsOf(client: BalanceClient, employee: { id: string; joinedOn: Date | null; leftOn: Date | null }): Promise<LeaveFacts> {
  const [requests, adjustments] = await Promise.all([
    client.leaveRequest.findMany({ where: { employeeId: employee.id, status: { in: ["PENDING", "APPROVED"] } }, select: { leaveType: true, startsOn: true, endsOn: true, status: true } }),
    client.leaveAdjustment.findMany({ where: { employeeId: employee.id }, select: { leaveKind: true, daysHundredths: true, effectiveOn: true } }),
  ]);
  return {
    joinedOn: day(employee.joinedOn),
    leftOn: day(employee.leftOn),
    requests: requests.map((r) => ({ leaveType: r.leaveType, startsOn: dateToDay(r.startsOn), endsOn: dateToDay(r.endsOn), status: r.status as "PENDING" | "APPROVED" })),
    adjustments: adjustments.map((a) => ({ leaveKind: a.leaveKind, daysHundredths: a.daysHundredths, effectiveOn: dateToDay(a.effectiveOn) })),
  };
}

/** Balance as of today, or as of the first or last day of a future or past leave year. */
function asOfFor(year: { from: string; to: string }): string {
  const today = businessToday();
  return today < year.from ? year.from : today > year.to ? year.to : today;
}

/**
 * Refuses a request (or its approval) that would take a balance below zero when the policy forbids it. A request
 * must stay within one leave year. `counted` = the request is already pending, so its days are in the balance.
 */
async function assertLeaveBalance(client: BalanceClient, policy: LeavePolicy, employee: { id: string; joinedOn: Date | null; leftOn: Date | null }, request: { leaveType: string; startsOn: string; endsOn: string }, counted: boolean) {
  const kind = balanceKindOf(request.leaveType);
  if (!kind) return;
  const year = leaveYearOf(request.startsOn, Number(policy.yearStartsIn));
  if (request.endsOn > year.to) throw new ValidationError(`The leave year ends on ${year.to}. Make one request for each leave year.`, { endsOn: "Split the request at the end of the leave year" });
  const balance = leaveBalance(policy, kind, await leaveFactsOf(client, employee), asOfFor(year));
  const refusal = balanceRefusal(policy, balance, counted ? 0 : dayCount(request.startsOn, request.endsOn) * 100);
  if (refusal) throw new ValidationError(refusal, { endsOn: "More days than the balance" });
}

/** An employee's balances for HR (hr.view); null while no leave policy is active. */
export async function getLeaveBalances(actor: StaffActor, employeeId: string): Promise<YearBalance[] | null> {
  await allow(actor, "hr.view");
  const employee = await db.employee.findFirst({ where: { id: employeeId, businessId: actor.businessId }, select: { id: true, joinedOn: true, leftOn: true } });
  if (!employee) throw new NotFoundError("Employee");
  return balancesOf(actor.businessId, employee);
}

/** Balances of the current leave year, or null while no leave policy is active. */
async function balancesOf(businessId: string, employee: { id: string; joinedOn: Date | null; leftOn: Date | null }): Promise<YearBalance[] | null> {
  const policy = await activeLeavePolicy(businessId);
  if (!policy) return null;
  const facts = await leaveFactsOf(db, employee);
  return BALANCE_KINDS.map((kind) => leaveBalance(policy, kind, facts, businessToday()));
}

async function overlapping(tx: Tx, employeeId: string, range: { startsOn: string; endsOn: string }, statuses: ("PENDING" | "APPROVED")[], exceptId?: string): Promise<boolean> {
  const others = await tx.leaveRequest.findMany({ where: { employeeId, status: { in: statuses }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { startsOn: true, endsOn: true } });
  return others.some((o) => rangesOverlap({ from: dateToDay(o.startsOn), to: dateToDay(o.endsOn) }, { from: range.startsOn, to: range.endsOn }));
}

/** Read before the transaction: the active leave policy and whether its "no approval" may apply (D-065 wins). */
async function leaveContext(businessId: string) {
  const policy = await activeLeavePolicy(businessId);
  const autoApprove = policy?.approval === "NOT_REQUIRED" && !(await approvalRequired(businessId, "LeaveRequest"));
  return { policy, autoApprove };
}

async function createLeave(tx: Tx, actor: StaffActor, employeeId: string, input: LeaveInput, context: Awaited<ReturnType<typeof leaveContext>>) {
  if (input.endsOn < input.startsOn) throw new ValidationError("The last day cannot be before the first day.", { endsOn: "Choose a later day" });
  if (dayCount(input.startsOn, input.endsOn) > MAX_LEAVE_DAYS) throw new ValidationError(`One request can cover up to ${MAX_LEAVE_DAYS} days.`, { endsOn: "Too long for one request" });
  // The row lock serializes requests and approvals of the same employee.
  await tx.$queryRaw`SELECT "id" FROM "employees" WHERE "id" = ${employeeId} FOR UPDATE`;
  const employee = await tx.employee.findFirst({ where: { id: employeeId, businessId: actor.businessId, status: "ACTIVE" }, select: { id: true, code: true, joinedOn: true, leftOn: true } });
  if (!employee) throw new ValidationError("Choose an active employee.", { employeeId: "Choose an active employee" });
  const dates = { joinedOn: day(employee.joinedOn), leftOn: day(employee.leftOn) };
  if (!employedOn(dates, input.startsOn) || !employedOn(dates, input.endsOn)) throw new ValidationError("These dates are outside the employment period.", { startsOn: "Outside the employment period" });
  if (await overlapping(tx, employee.id, input, ["PENDING", "APPROVED"])) throw new ValidationError("Another pending or approved request covers some of these days.", { startsOn: "Overlaps another request" });
  if (context.policy) await assertLeaveBalance(tx, context.policy, employee, input, false);
  // The leave policy may say no approval is needed: the request is recorded as approved and its days marked.
  const approved = context.autoApprove;
  const leave = await tx.leaveRequest.create({
    data: {
      businessId: actor.businessId,
      employeeId: employee.id,
      leaveType: input.leaveType,
      startsOn: dayToDate(input.startsOn),
      endsOn: dayToDate(input.endsOn),
      reason: input.reason || null,
      ...(approved ? { status: "APPROVED" as const, decidedAt: new Date(), decisionNote: "No approval needed under the leave policy." } : { status: "PENDING" as const }),
    },
  });
  if (approved) {
    await tx.attendance.createMany({
      data: eachDay(input.startsOn, input.endsOn).map((d) => ({ businessId: actor.businessId, employeeId: employee.id, day: dayToDate(d), status: "LEAVE" as const, note: input.leaveType, recordedById: actor.userId })),
      skipDuplicates: true,
    });
  }
  await recordAudit(tx, actor, { action: approved ? "leave.approved_by_policy" : "leave.requested", entityType: "LeaveRequest", entityId: leave.id, after: { employee: employee.code, ...input, status: approved ? "APPROVED" : "PENDING" } });
}

const adjustmentSchema = z.object({
  leaveType: z.string().trim().min(2, "Enter the kind of leave").max(60),
  days: z.string().trim().regex(/^-?\d{1,3}(\.\d{1,2})?$/, "Enter days like 1, 0.5 or -2"),
  reason: z.string().trim().min(3, "Enter a reason").max(300),
  effectiveOn: requiredDay(),
});

/**
 * A correction of an employee's leave, positive or negative. Append-only: a wrong one is corrected by another. The
 * employee is looked up in the actor's business inside the transaction. Corrections of annual or sick leave count
 * in the balance from their day once the leave policy is active (D-075).
 */
export async function recordLeaveAdjustment(actor: StaffActor, employeeId: string, raw: unknown) {
  await allow(actor, "hr.approve");
  const input = adjustmentSchema.parse(raw);
  const [whole = "0", fraction = ""] = input.days.replace("-", "").split(".");
  const hundredths = (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (input.days.startsWith("-") ? -1 : 1);
  if (hundredths === 0) throw new ValidationError("Enter a number of days other than 0.", { days: "Enter days other than 0" });
  return db.$transaction(async (tx) => {
    const employee = await tx.employee.findFirst({ where: { id: employeeId, businessId: actor.businessId }, select: { id: true, code: true, userId: true } });
    if (!employee) throw new NotFoundError("Employee");
    if (employee.userId === actor.userId) throw new DomainError("You cannot adjust your own leave.", "SELF_APPROVAL");
    const saved = await tx.leaveAdjustment.create({
      data: { businessId: actor.businessId, employeeId: employee.id, leaveKind: input.leaveType, daysHundredths: hundredths, reason: input.reason, effectiveOn: dayToDate(input.effectiveOn), createdById: actor.userId },
    });
    await recordAudit(tx, actor, { action: "leave.adjusted", entityType: "LeaveAdjustment", entityId: saved.id, after: { employee: employee.code, ...input } });
    return { id: saved.id };
  });
}

/** HR enters a request for an employee, for example one without a staff account. */
export async function createLeaveForEmployee(actor: StaffActor, employeeId: string, raw: unknown) {
  await allow(actor, "hr.manage");
  const input = leaveSchema.parse(raw);
  const context = await leaveContext(actor.businessId);
  await db.$transaction((tx) => createLeave(tx, actor, employeeId, input, context), HEAVY_TRANSACTION);
}

export async function listLeave(actor: StaffActor, filters: { status?: string; page?: number }) {
  await allow(actor, "hr.view", "hr.approve");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = (["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const).find((s) => s === filters.status);
  const where: Prisma.LeaveRequestWhereInput = { businessId: actor.businessId, ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    db.leaveRequest.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * HR_PAGE_SIZE, take: HR_PAGE_SIZE, include: { employee: { select: { id: true, code: true, name: true, userId: true } } } }),
    db.leaveRequest.count({ where }),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, days: dayCount(dateToDay(r.startsOn), dateToDay(r.endsOn)), isOwn: r.employee.userId === actor.userId })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / HR_PAGE_SIZE)),
  };
}

/** Active employees for the "enter a leave request" picker. */
export async function listEmployeeOptions(actor: StaffActor) {
  await allow(actor, "hr.manage");
  return db.employee.findMany({ where: { businessId: actor.businessId, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } });
}

/** Throws unless the actor may see this request: HR staff, or the employee it belongs to. */
export async function assertLeaveVisible(actor: StaffActor, id: string): Promise<void> {
  await assertModuleEnabled(actor.businessId, "hr");
  const own: Prisma.LeaveRequestWhereInput = can(actor, "hr.view") || can(actor, "hr.approve") ? {} : { employee: { userId: actor.userId } };
  const found = await db.leaveRequest.findFirst({ where: { id, businessId: actor.businessId, ...own }, select: { id: true } });
  if (!found) throw new NotFoundError("Leave request");
}

const decisionSchema = z.object({ decision: z.enum(["APPROVED", "REJECTED"], "Choose approve or reject"), note: z.string().trim().max(500).optional().default("") });

/** Approval marks LEAVE for every calendar day without attendance. Employees never decide their own request. */
export async function decideLeave(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "hr.approve");
  const input = decisionSchema.parse(raw);
  if (input.decision === "REJECTED" && !input.note) throw new ValidationError("Say why the request is rejected.", { note: "Enter a reason" });
  // Rejecting never waits: only granting the leave is protected.
  const required = input.decision === "APPROVED" && (await approvalRequired(actor.businessId, "LeaveRequest"));
  const policy = input.decision === "APPROVED" ? await activeLeavePolicy(actor.businessId) : null;
  return db.$transaction(async (tx) => {
    const found = await tx.leaveRequest.findFirst({ where: { id, businessId: actor.businessId }, include: { employee: { select: { code: true } } } });
    if (!found) throw new NotFoundError("Leave request");
    await tx.$queryRaw`SELECT "id" FROM "employees" WHERE "id" = ${found.employeeId} FOR UPDATE`;
    const employee = await tx.employee.findUniqueOrThrow({ where: { id: found.employeeId }, select: { id: true, userId: true, joinedOn: true, leftOn: true } });
    if (employee.userId === actor.userId) throw new DomainError("You cannot decide your own leave request.", "SELF_APPROVAL");
    if (found.status === "PENDING") await assertApprovedTx(tx, required, actor.businessId, "LeaveRequest", found);
    const range = { startsOn: dateToDay(found.startsOn), endsOn: dateToDay(found.endsOn) };
    if (input.decision === "APPROVED" && (await overlapping(tx, found.employeeId, range, ["APPROVED"], found.id))) throw new ConflictError("An approved leave already covers some of these days.");
    // A pending request is already in the balance; approving it must not leave the balance below zero (D-075).
    if (policy && found.status === "PENDING") await assertLeaveBalance(tx, policy, employee, { leaveType: found.leaveType, ...range }, true);
    const updated = await tx.leaveRequest.updateMany({ where: { id: found.id, status: "PENDING" }, data: { status: input.decision, decidedById: actor.userId, decidedAt: new Date(), decisionNote: input.note || null } });
    if (updated.count !== 1) throw new ConflictError("This request was already decided or cancelled.");
    let marked = 0;
    if (input.decision === "APPROVED") {
      const result = await tx.attendance.createMany({
        data: eachDay(range.startsOn, range.endsOn).map((d) => ({ businessId: actor.businessId, employeeId: found.employeeId, day: dayToDate(d), status: "LEAVE" as const, note: found.leaveType, recordedById: actor.userId })),
        skipDuplicates: true,
      });
      marked = result.count;
    }
    await recordAudit(tx, actor, {
      action: input.decision === "APPROVED" ? "leave.approved" : "leave.rejected",
      entityType: "LeaveRequest",
      entityId: found.id,
      before: { status: "PENDING" },
      after: { status: input.decision, employee: found.employee.code, ...range, attendanceDaysMarked: marked },
      reason: input.note || null,
    });
    return { marked };
  }, HEAVY_TRANSACTION);
}

// ---------- Self view: needs an active linked employee, no HR permission ----------

async function ownEmployee(actor: StaffActor) {
  await assertModuleEnabled(actor.businessId, "hr");
  return db.employee.findFirst({ where: { userId: actor.userId, businessId: actor.businessId, status: "ACTIVE" }, include: { department: { select: { name: true } } } });
}

const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;

/** The signed-in staff member's own record, or null when no active employee is linked. */
export async function getMyHr(actor: StaffActor, monthParam?: string) {
  const employee = await ownEmployee(actor);
  if (!employee) return null;
  const month = monthParam && MONTH.test(monthParam) ? monthParam : businessToday().slice(0, 7);
  const start = `${month}-01`;
  const next = `${addDays(start, 31).slice(0, 7)}-01`;
  const [attendance, leave, balances] = await Promise.all([
    db.attendance.findMany({ where: { employeeId: employee.id, day: { gte: dayToDate(start), lt: dayToDate(next) } }, orderBy: { day: "desc" }, select: { id: true, day: true, status: true, checkIn: true, checkOut: true, note: true } }),
    db.leaveRequest.findMany({ where: { employeeId: employee.id }, orderBy: { createdAt: "desc" }, take: 50 }),
    balancesOf(actor.businessId, employee),
  ]);
  return { employee, month, previousMonth: addDays(start, -1).slice(0, 7), nextMonth: next.slice(0, 7), attendance, leave, balances };
}

export async function requestMyLeave(actor: StaffActor, raw: unknown) {
  const employee = await ownEmployee(actor);
  if (!employee) throw new ForbiddenError();
  const input = leaveSchema.parse(raw);
  const context = await leaveContext(actor.businessId);
  await db.$transaction((tx) => createLeave(tx, actor, employee.id, input, context), HEAVY_TRANSACTION);
}

export async function cancelMyLeave(actor: StaffActor, id: string) {
  const employee = await ownEmployee(actor);
  if (!employee) throw new ForbiddenError();
  await db.$transaction(async (tx) => {
    const own = await tx.leaveRequest.findFirst({ where: { id, employeeId: employee.id }, select: { id: true } });
    if (!own) throw new NotFoundError("Leave request");
    const updated = await tx.leaveRequest.updateMany({ where: { id, employeeId: employee.id, status: "PENDING" }, data: { status: "CANCELLED", decidedAt: new Date(), decidedById: actor.userId } });
    if (updated.count !== 1) throw new ConflictError("Only pending requests can be cancelled.");
    await recordAudit(tx, actor, { action: "leave.cancelled", entityType: "LeaveRequest", entityId: id, before: { status: "PENDING" }, after: { status: "CANCELLED" } });
  });
}
