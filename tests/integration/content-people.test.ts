/**
 * Content pages and theme, teams and team record scope (D-067), HR attendance and leave (D-071), automation rules,
 * consent-governed campaigns (D-055) and approval chains with delegation, against a real Postgres (TEST_DATABASE_URL
 * only; the suite resets it). Needs every migration. Written but NOT run yet. No provider is connected and no row
 * switches one on, so nothing here can reach a network: deliveries are recorded UNCONFIGURED.
 * Cases already in gate4-10-completion.test.ts (one-step self-approval, assigned-only scope) are not repeated.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { addDays, businessToday, dayToDate } from "@/lib/calendar-day";
import { env } from "@/lib/env";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { createChain, createDelegation, createRequest, decideRequest, cancelRequest, getRequest, listRequests, revokeDelegation } from "@/modules/approvals/approvals.service";
import { runAutomations } from "@/modules/automation/engine";
import { saveAutomationRule, setAutomationRuleActive } from "@/modules/automation/automation.service";
import { cancelCampaign, getCampaign, saveCampaign, scheduleCampaign } from "@/modules/campaigns/campaign.service";
import { campaignDedupKey } from "@/modules/campaigns/rules";
import { runCampaigns } from "@/modules/campaigns/run.job";
import { confirmUnsubscribe } from "@/modules/campaigns/unsubscribe.service";
import { createUnsubscribeToken } from "@/modules/campaigns/unsubscribe-token";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import { createContentPage, getPublishedPages, getStorefrontPage, setContentPagePublished, updateContentPage } from "@/modules/content/page.service";
import { getCustomer360, recordConsentByStaff } from "@/modules/crm/customer-360";
import { createLeaveForEmployee, decideLeave, exportAttendanceCsv, getAttendanceSheet, requestMyLeave, saveAttendanceSheet, saveEmployee } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";
import { saveStaffScope } from "@/modules/identity/scope";
import { addTeamMember, removeTeamMember, saveTeam } from "@/modules/identity/team.service";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { attemptDelivery } from "@/modules/messaging/dispatch.service";
import { getAdminOrder, listAdminOrders } from "@/modules/orders/admin-orders";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { getStorefrontThemeCss, getThemeForAdmin, saveTheme } from "@/modules/settings/theme.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

// Storefront reads are "use cache" functions; outside Next.js cacheTag/cacheLife throw, so they are no-ops here.
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/cache")>()), cacheTag: () => undefined, cacheLife: () => undefined }));

let owner: StaffActor;
let marketing: StaffActor;
let crm: StaffActor;
let businessId: string;

const SKU = "SER-HYDRA-30";
const today = businessToday();
const key = () => randomUUID().replace(/-/g, "");
const variant = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } });
const enable = (moduleKey: string) => db.featureFlag.create({ data: { businessId, moduleKey, enabled: true } });

async function placedOrder(phone: string) {
  const cart = await getOrCreateCart(businessId, null, null);
  await setCartQuantity(businessId, cart.id, (await variant()).id, 1, "set");
  const placed = await placeOrder(
    { businessId, cartToken: cart.token, userId: null },
    { name: "Rina Begum", phone, email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 3, Road 8", note: "", paymentMethod: "COD", idempotencyKey: key() },
  );
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  marketing = await createStaffActor(businessId, "marketing_manager");
  crm = await createStaffActor(businessId, "crm_agent");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId: (await variant()).id, quantity: 100, reason: "OPENING_BALANCE" });
});

afterEach(() => {
  delete process.env.APPROVAL_REQUIRED_FOR;
});

describe("store pages (legal, FAQ)", () => {
  const body = "## Returns\nReturn unused items within 7 days. See the [FAQ](/pages/faq).";

  it("creates drafts with a slug from the title and refuses bad, missing or used slugs and unsafe links", async () => {
    const page = await createContentPage(marketing, { title: "Returns policy", body });
    expect(page).toMatchObject({ slug: "returns-policy", status: "DRAFT", publishedAt: null });
    expect(await db.auditLog.count({ where: { action: "content.page_created", entityId: page.id } })).toBe(1);
    await expect(createContentPage(marketing, { title: "Returns policy", body })).rejects.toMatchObject({ fieldErrors: { slug: expect.any(String) } });
    await expect(createContentPage(marketing, { title: "Returns again", slug: "returns policy!", body })).rejects.toBeInstanceOf(ValidationError);
    // Bangla-only title: no ASCII slug can be made, so one must be typed.
    await expect(createContentPage(marketing, { title: "ফেরত নীতি", body })).rejects.toBeInstanceOf(ValidationError);
    await expect(createContentPage(marketing, { title: "Terms", body: "Read [this](http://example.com/terms)." })).rejects.toMatchObject({ fieldErrors: { body: expect.stringContaining("http://example.com/terms") } });
    await expect(createContentPage(crm, { title: "Privacy", body })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("shows only published pages on the storefront, and keeps the first publication date", async () => {
    const faq = await createContentPage(marketing, { title: "Frequently asked questions", slug: "faq", body: "## Delivery\nInside Dhaka in 1–2 days.", showInFooter: true });
    expect(await getStorefrontPage("faq")).toBeNull();
    expect((await getPublishedPages()).map((p) => p.slug)).not.toContain("faq");

    await setContentPagePublished(marketing, faq.id, true);
    expect(await getStorefrontPage("faq")).toMatchObject({ slug: "faq", title: "Frequently asked questions" });
    expect(await getPublishedPages()).toEqual(expect.arrayContaining([expect.objectContaining({ slug: "faq", showInFooter: true })]));
    await expect(setContentPagePublished(marketing, faq.id, true)).rejects.toBeInstanceOf(ConflictError);
    const firstPublished = (await db.contentPage.findUniqueOrThrow({ where: { id: faq.id } })).publishedAt!;

    await setContentPagePublished(marketing, faq.id, false);
    expect(await getStorefrontPage("faq")).toBeNull();
    await setContentPagePublished(marketing, faq.id, true);
    expect((await db.contentPage.findUniqueOrThrow({ where: { id: faq.id } })).publishedAt).toEqual(firstPublished);
    expect(await db.auditLog.count({ where: { entityId: faq.id, action: { in: ["content.page_published", "content.page_unpublished"] } } })).toBe(3);
    // A draft stays hidden.
    expect(await getStorefrontPage("returns-policy")).toBeNull();
  });

  it("keeps the slug on an edit without one and refuses a stale editor", async () => {
    const page = await db.contentPage.findFirstOrThrow({ where: { businessId, slug: "returns-policy" } });
    const version = page.updatedAt.toISOString();
    await updateContentPage(marketing, page.id, { title: "Returns and refunds", body, updatedAt: version });
    expect(await db.contentPage.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ slug: "returns-policy", title: "Returns and refunds" });
    await expect(updateContentPage(marketing, page.id, { title: "Returns, take two", body, updatedAt: version })).rejects.toBeInstanceOf(ConflictError);
    await expect(updateContentPage(marketing, page.id, { title: "Returns", slug: "faq", body })).rejects.toMatchObject({ fieldErrors: { slug: expect.any(String) } });
  });
});

describe("storefront theme", () => {
  it("refuses unreadable colours and invalid values without saving, then saves and audits a readable theme", async () => {
    await expect(saveTheme(marketing, { primary: "#ffffff", primaryForeground: "#ffffff" })).rejects.toMatchObject({ fieldErrors: { primaryForeground: expect.stringContaining("contrast of 1.00:1") } });
    await expect(saveTheme(marketing, { primary: "red" })).rejects.toBeInstanceOf(ZodError);
    await expect(saveTheme(marketing, { font: "comic" })).rejects.toBeInstanceOf(ZodError);
    expect((await getThemeForAdmin(marketing)).updatedAt).toBeNull();
    expect(await getStorefrontThemeCss()).toBeNull();

    await saveTheme(marketing, { primary: "#1d4ed8", font: "serif" });
    expect((await getThemeForAdmin(marketing)).theme).toMatchObject({ primary: "#1d4ed8", primaryForeground: "#ffffff", font: "serif" });
    expect(await getStorefrontThemeCss()).toContain("--primary:#1d4ed8");
    expect(await db.auditLog.count({ where: { action: "content.theme_updated" } })).toBe(1);
    await expect(saveTheme(crm, { primary: "#1d4ed8" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("teams and team record scope (D-067)", () => {
  it("creates a team, refuses a duplicate name and a member added twice", async () => {
    const team = await saveTeam(owner, null, { name: "Dhaka desk" });
    await expect(saveTeam(owner, null, { name: "Dhaka desk" })).rejects.toBeInstanceOf(ValidationError);
    const agent = await createStaffActor(businessId, "order_agent");
    await addTeamMember(owner, team.id, agent.staffId);
    await expect(addTeamMember(owner, team.id, agent.staffId)).rejects.toBeInstanceOf(ConflictError);
    await expect(saveTeam(crm, null, { name: "No permission" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.auditLog.count({ where: { entityId: team.id, action: { in: ["team.created", "team.member_added"] } } })).toBe(2);
  });

  it("limits a team-limited agent to their team's assigned orders and customers, only by explicit choice", async () => {
    const team = await saveTeam(owner, null, { name: "Chattogram desk" });
    const [a, b, c] = [await createStaffActor(businessId, "order_agent"), await createStaffActor(businessId, "order_agent"), await createStaffActor(businessId, "order_agent")];
    await addTeamMember(owner, team.id, a.staffId);
    await addTeamMember(owner, team.id, b.staffId);
    const [mine, teammate, other] = [await placedOrder("01711000101"), await placedOrder("01711000102"), await placedOrder("01711000103")];
    await db.orderAssignment.createMany({ data: [{ orderId: mine.id, assigneeId: a.userId }, { orderId: teammate.id, assigneeId: b.userId }, { orderId: other.id, assigneeId: c.userId }] });

    // Membership alone limits nobody.
    expect((await getAdminOrder(a, other.id)).id).toBe(other.id);

    const limit = { assignedOnly: false, warehouseIds: [], locationIds: [] };
    await expect(saveStaffScope(owner, a.staffId, { ...limit, assignedOnly: true, teamOnly: true })).rejects.toBeInstanceOf(ValidationError);
    await saveStaffScope(owner, a.staffId, { ...limit, teamOnly: true });
    expect((await getAdminOrder(a, teammate.id)).id).toBe(teammate.id);
    await expect(getAdminOrder(a, other.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listAdminOrders(a, {})).rows.map((o) => o.id).sort()).toEqual([mine.id, teammate.id].sort());
    expect((await getCustomer360(a, teammate.customerId)).id).toBe(teammate.customerId);
    await expect(getCustomer360(a, other.customerId)).rejects.toBeInstanceOf(NotFoundError);
    // The teammate is not limited by being in a team.
    expect((await getAdminOrder(b, other.id)).id).toBe(other.id);

    // A save that does not mention the team limit keeps it.
    await saveStaffScope(owner, a.staffId, limit);
    await expect(getAdminOrder(a, other.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.staffTeamScope.count({ where: { staffId: a.staffId } })).toBe(1);

    // Leaving the team, or the team being switched off, narrows it to their own records.
    await removeTeamMember(owner, team.id, b.staffId);
    await expect(getAdminOrder(a, teammate.id)).rejects.toBeInstanceOf(NotFoundError);
    await addTeamMember(owner, team.id, b.staffId);
    await saveTeam(owner, team.id, { name: "Chattogram desk", isActive: false });
    await expect(getAdminOrder(a, teammate.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getAdminOrder(a, mine.id)).id).toBe(mine.id);

    // Only an explicit choice removes it.
    await saveStaffScope(owner, a.staffId, { ...limit, teamOnly: false });
    expect((await getAdminOrder(a, other.id)).id).toBe(other.id);
    expect(await db.staffTeamScope.count({ where: { staffId: a.staffId } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "staff.scope_changed", entityId: a.staffId } })).toBe(3);
  });
});

describe("HR attendance and leave", () => {
  let hr: StaffActor;
  let hr2: StaffActor;
  let employeeId: string;
  let employeeCode: string;
  let ownEmployeeId: string;

  beforeAll(async () => {
    await enable("hr");
    hr = await createStaffActor(businessId, "hr_manager");
    hr2 = await createStaffActor(businessId, "hr_manager");
  });

  it("checks employment dates", async () => {
    await expect(saveEmployee(hr, null, { name: "Late Joiner", status: "ACTIVE", joinedOn: "2024-05-01", leftOn: "2024-04-01" })).rejects.toMatchObject({ fieldErrors: { leftOn: expect.any(String) } });
    await expect(saveEmployee(hr, null, { name: "Already Left", status: "ACTIVE", joinedOn: "2020-01-01", leftOn: addDays(today, -1) })).rejects.toMatchObject({ fieldErrors: { leftOn: expect.stringContaining("make the employee inactive") } });
    // A phone number, so the export test can show it is left out of the CSV.
    const saved = await saveEmployee(hr, null, { name: "Kamal Hossain", status: "ACTIVE", joinedOn: "2020-01-01", designation: "Packer", phone: "01711000999" });
    employeeId = saved.id;
    employeeCode = saved.code;
    ownEmployeeId = (await saveEmployee(hr, null, { name: "HR Two", status: "ACTIVE", joinedOn: "2020-01-01", userId: hr2.userId })).id;
    const newcomer = await saveEmployee(hr, null, { name: "Starts Today", status: "ACTIVE", joinedOn: today });
    await expect(saveAttendanceSheet(hr, { day: addDays(today, -1), rows: [{ employeeId: newcomer.id, status: "PRESENT" }] })).rejects.toMatchObject({ fieldErrors: { [newcomer.id]: expect.any(String) } });
  });

  it("saves a day's sheet, audits a correction and refuses stale, future, wrong-time and own rows", async () => {
    const row = { employeeId, status: "PRESENT", checkIn: "09:00", checkOut: "17:30", note: "", version: "" };
    await expect(saveAttendanceSheet(hr, { day: addDays(today, 1), rows: [row] })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveAttendanceSheet(hr, { day: today, rows: [{ ...row, checkOut: "08:00" }] })).rejects.toMatchObject({ fieldErrors: { [employeeId]: expect.any(String) } });
    expect(await saveAttendanceSheet(hr, { day: today, rows: [row] })).toEqual({ created: 1, corrected: 0 });
    await expect(saveAttendanceSheet(hr, { day: today, rows: [row] })).rejects.toBeInstanceOf(ConflictError);
    const sheet = (await getAttendanceSheet(hr, { day: today })).find((r) => r.employeeId === employeeId)!;
    expect(sheet).toMatchObject({ status: "PRESENT", checkIn: "09:00", checkOut: "17:30" });
    expect(await saveAttendanceSheet(hr, { day: today, rows: [{ ...row, status: "LATE", checkIn: "10:15", version: sheet.version }] })).toEqual({ created: 0, corrected: 1 });
    expect(await db.auditLog.count({ where: { action: "attendance.corrected" } })).toBe(1);
    await expect(saveAttendanceSheet(hr2, { day: today, rows: [{ ...row, employeeId: ownEmployeeId }] })).rejects.toMatchObject({ fieldErrors: { [ownEmployeeId]: expect.any(String) } });
  });

  it("refuses overlapping leave, marks attendance on approval and never lets anyone decide their own", async () => {
    const [start, end] = [addDays(today, 20), addDays(today, 22)];
    await createLeaveForEmployee(hr, employeeId, { leaveType: "Casual leave", startsOn: start, endsOn: end, reason: "Family event" });
    await expect(createLeaveForEmployee(hr, employeeId, { leaveType: "Casual leave", startsOn: end, endsOn: addDays(today, 24), reason: "" })).rejects.toMatchObject({ fieldErrors: { startsOn: expect.any(String) } });
    await expect(createLeaveForEmployee(hr, employeeId, { leaveType: "Casual leave", startsOn: end, endsOn: start, reason: "" })).rejects.toBeInstanceOf(ValidationError);
    const leave = await db.leaveRequest.findFirstOrThrow({ where: { employeeId, startsOn: dayToDate(start) } });
    expect(leave.status).toBe("PENDING");

    await expect(decideLeave(hr, leave.id, { decision: "REJECTED" })).rejects.toMatchObject({ fieldErrors: { note: expect.any(String) } });
    expect(await decideLeave(hr, leave.id, { decision: "APPROVED" })).toEqual({ marked: 3 });
    expect(await db.attendance.findMany({ where: { employeeId, day: { gte: dayToDate(start), lte: dayToDate(end) } }, select: { status: true } })).toEqual([{ status: "LEAVE" }, { status: "LEAVE" }, { status: "LEAVE" }]);
    await expect(decideLeave(hr, leave.id, { decision: "APPROVED" })).rejects.toBeInstanceOf(ConflictError);

    await requestMyLeave(hr2, { leaveType: "Sick leave", startsOn: addDays(today, 30), endsOn: addDays(today, 30), reason: "" });
    const own = await db.leaveRequest.findFirstOrThrow({ where: { employeeId: ownEmployeeId } });
    await expect(decideLeave(hr2, own.id, { decision: "APPROVED" })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    expect((await db.leaveRequest.findUniqueOrThrow({ where: { id: own.id } })).status).toBe("PENDING");
    await decideLeave(hr, own.id, { decision: "REJECTED", note: "Shop is short-staffed that day" });
    expect(await db.attendance.count({ where: { employeeId: ownEmployeeId } })).toBe(0);
  });

  it("exports attendance only with reports.export (D-071)", async () => {
    const result = await exportAttendanceCsv(hr, { from: today, to: addDays(today, 22) });
    expect(result.rowCount).toBe(4);
    expect(result.csv).toContain(employeeCode);
    // Kamal's number is stored (checked here, so the next line cannot pass because nothing was saved) and not exported.
    expect((await db.employee.findUniqueOrThrow({ where: { id: employeeId } })).phoneE164).toBe("+8801711000999");
    expect(result.csv).not.toContain("1711000999");
    const noExport = { ...hr, permissions: new Set([...hr.permissions].filter((p) => p !== "reports.export")) } as StaffActor;
    await expect(exportAttendanceCsv(noExport, { from: today, to: today })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(exportAttendanceCsv(hr, { from: today, to: addDays(today, 400) })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.auditLog.count({ where: { action: "attendance.exported" } })).toBe(1);
  });
});

describe("automation rules", () => {
  const rule = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    event: "order.placed",
    conditions: [{ fact: "order.paymentMethod", op: "eq", value: "COD" }],
    actions: [
      { type: "task", title: "Call to confirm the COD order", assigneeId: crm.userId, dueInHours: 4 },
      { type: "risk_flag", kind: "Check address", note: "" },
      { type: "customer_tag", tag: "cod-buyer" },
    ],
    ...extra,
  });

  it("is closed while the module is off and validates rules", async () => {
    await expect(saveAutomationRule(owner, null, rule("COD follow-up"))).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await enable("automation");
    await expect(saveAutomationRule(crm, null, rule("COD follow-up"))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveAutomationRule(owner, null, rule("Bad value", { conditions: [{ fact: "order.source", op: "eq", value: "NOPE" }] }))).rejects.toBeInstanceOf(ZodError);
    await expect(saveAutomationRule(owner, null, rule("Bad op", { conditions: [{ fact: "order.total", op: "neq", value: "100" }] }))).rejects.toBeInstanceOf(ZodError);
    // Automation never messages a customer: there is no such action.
    await expect(saveAutomationRule(owner, null, rule("Sends SMS", { actions: [{ type: "sms", body: "Hello" }] }))).rejects.toBeInstanceOf(ZodError);
    await expect(saveAutomationRule(owner, null, rule("Ghost task", { actions: [{ type: "task", title: "Nobody does this", assigneeId: "no-such-user", dueInHours: 1 }] }))).rejects.toMatchObject({ fieldErrors: { "actions.0.assigneeId": expect.any(String) } });
    const id = await saveAutomationRule(owner, null, rule("COD follow-up"));
    expect((await db.automationRule.findUniqueOrThrow({ where: { id } })).active).toBe(false);
    await expect(saveAutomationRule(owner, null, rule("COD follow-up"))).rejects.toMatchObject({ fieldErrors: { name: expect.any(String) } });
  });

  it("creates a task, flag and tag once per event, sends nothing and leaves the order alone", async () => {
    const id = (await db.automationRule.findFirstOrThrow({ where: { businessId, name: "COD follow-up" } })).id;
    const big = await saveAutomationRule(owner, null, rule("Big orders only", { conditions: [{ fact: "order.total", op: "gte", value: "1000000" }], actions: [{ type: "order_note", body: "Large order" }] }));
    const o = await placedOrder("01811000201");
    const event = await db.outboxEvent.findFirstOrThrow({ where: { type: "order.placed", payload: { path: ["orderId"], equals: o.id } } });
    const dispatches = await db.messageDispatch.count();

    await runAutomations(event);
    expect(await db.automationRun.count({ where: { outboxEventId: event.id } })).toBe(0);

    await setAutomationRuleActive(owner, id, true);
    await setAutomationRuleActive(owner, big, true);
    await expect(saveAutomationRule(owner, id, rule("COD follow-up", { event: "payment.received" }))).rejects.toBeInstanceOf(ConflictError);
    await runAutomations(event);
    await runAutomations(event);
    expect(await db.automationRun.findMany({ where: { outboxEventId: event.id }, select: { ruleId: true, succeeded: true } })).toEqual([{ ruleId: id, succeeded: true }]);
    expect(await db.followUpTask.count({ where: { orderId: o.id, assigneeId: crm.userId } })).toBe(1);
    expect(await db.orderRiskFlag.findMany({ where: { orderId: o.id, kind: "Check address" }, select: { status: true } })).toEqual([{ status: "OPEN" }]);
    expect(await db.customerTagAssignment.count({ where: { customerId: o.customerId, tag: { name: "cod-buyer" } } })).toBe(1);
    // The non-matching rule left no note.
    expect(await db.orderNote.count({ where: { orderId: o.id, authorName: { startsWith: "Automation" } } })).toBe(0);
    expect(await db.messageDispatch.count()).toBe(dispatches);
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id }, select: { status: true, totalMinor: true } })).toEqual({ status: o.status, totalMinor: o.totalMinor });
  });
});

describe("campaigns (consent only, nothing sent without a provider)", () => {
  const TAG = "campaign-test";
  let campaignId: string;
  let customers: { consented: string; none: string; optedOut: string; noMobile: string };

  async function tagged(name: string, phoneE164: string, consent: boolean) {
    const c = await db.customer.create({ data: { businessId, name, phoneE164 } });
    const tag = await db.customerTag.upsert({ where: { businessId_name: { businessId, name: TAG } }, create: { businessId, name: TAG }, update: {} });
    await db.customerTagAssignment.create({ data: { customerId: c.id, tagId: tag.id } });
    if (consent) await recordConsentByStaff(owner, c.id, { channel: "SMS", purpose: "MARKETING", granted: true, source: "Shop counter" });
    return c.id;
  }

  const input = (name: string, extra: Record<string, unknown> = {}) => ({ name, channel: "SMS", body: "Hi {{customerName}}, new arrivals at {{storeName}} this week.", segment: { tags: [TAG] }, ...extra });

  it("is closed while the module is off", async () => {
    await expect(saveCampaign(marketing, null, input("Eid sale"))).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await enable("campaigns");
    customers = {
      consented: await tagged("Consented", "+8801911000301", true),
      none: await tagged("No consent", "+8801911000302", false),
      optedOut: await tagged("Opts out", "+8801911000303", true),
      noMobile: await tagged("Landline", "+88021234567", true),
    };
  });

  it("saves a draft that sends nothing and counts only consented, reachable customers", async () => {
    await expect(saveCampaign(marketing, null, input("Bad", { body: "Hi {{orderNumber}}, new arrivals." }))).rejects.toBeInstanceOf(ZodError);
    await expect(saveCampaign(crm, null, input("No permission"))).rejects.toBeInstanceOf(ForbiddenError);
    campaignId = await saveCampaign(marketing, null, input("Eid sale"));
    await expect(saveCampaign(marketing, null, input("Eid sale"))).rejects.toBeInstanceOf(ValidationError);
    const c = await getCampaign(marketing, campaignId);
    expect(c).toMatchObject({ status: "DRAFT", providerReady: false, audience: { matched: 4, ready: 2, skippedNoConsent: 1, skippedNoContact: 1 } });
    expect(await db.messageDispatch.count({ where: { event: "campaign" } })).toBe(0);
  });

  it("respects an opt-out from the unsubscribe link", async () => {
    await confirmUnsubscribe(createUnsubscribeToken(customers.optedOut, "SMS", env().AUTH_SECRET), "203.0.113.7");
    expect(await db.customerConsent.findUniqueOrThrow({ where: { customerId_channel_purpose: { customerId: customers.optedOut, channel: "SMS", purpose: "MARKETING" } } })).toMatchObject({ granted: false });
    expect((await getCampaign(marketing, campaignId)).audience).toMatchObject({ ready: 1, skippedNoConsent: 2 });
    await expect(confirmUnsubscribe(`${customers.optedOut}.S.${"x".repeat(22)}`, "203.0.113.7")).rejects.toMatchObject({ code: "INVALID_LINK" });
  });

  it("refuses to schedule, and the worker creates nothing, while no provider is connected", async () => {
    await expect(scheduleCampaign(marketing, campaignId, { scheduledAt: "" })).rejects.toMatchObject({ code: "UNCONFIGURED" });
    expect((await db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status).toBe("DRAFT");
    // Even a campaign that is due (as if scheduled while a provider was connected) waits.
    await db.campaign.update({ where: { id: campaignId }, data: { status: "SCHEDULED", scheduledAt: new Date(Date.now() - 60_000) } });
    expect(await runCampaigns(businessId)).toMatchObject({ campaigns: 1, sent: 0, waitingForProvider: 1 });
    expect(await db.messageDispatch.count({ where: { event: "campaign" } })).toBe(0);
    expect((await db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).status).toBe("SCHEDULED");
  });

  it("records a queued message UNCONFIGURED, never SENT, and re-checks consent at sending (D-055)", async () => {
    const queued = (customerId: string) =>
      db.messageDispatch.create({
        data: { businessId, event: "campaign", customerId, channel: "SMS", purpose: "MARKETING", status: "QUEUED", renderedBody: "Hi, new arrivals.", dedupKey: campaignDedupKey(campaignId, customerId, "SMS"), campaignDispatch: { create: { campaignId } } },
      });
    const [ok, out] = [await queued(customers.consented), await queued(customers.optedOut)];
    expect(await attemptDelivery(ok.id)).toBe("UNCONFIGURED");
    expect(await db.messageDispatch.findUniqueOrThrow({ where: { id: ok.id } })).toMatchObject({ status: "UNCONFIGURED", providerMessageId: null, sentAt: null });
    expect(await db.messageDispatchEvent.count({ where: { dispatchId: ok.id, status: "UNCONFIGURED" } })).toBe(1);
    expect(await attemptDelivery(out.id)).toBe("SKIPPED_NO_CONSENT");
    expect(await db.messageDispatch.count({ where: { event: "campaign", status: { in: ["SENT", "DELIVERED"] } } })).toBe(0);

    await cancelCampaign(marketing, campaignId, { reason: "No provider yet" });
    await expect(saveCampaign(marketing, campaignId, input("Eid sale"))).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("approval chains, delegation and history", () => {
  let requester: StaffActor;
  let approver: StaffActor;
  let delegate: StaffActor;
  let approverChain: string;

  beforeAll(async () => {
    await enable("approvals");
    [requester, approver, delegate] = [await createStaffActor(businessId, "store_admin"), await createStaffActor(businessId, "store_admin"), await createStaffActor(businessId, "store_admin")];
    approverChain = (await createChain(owner, { name: "Approver signs", steps: [{ kind: "USER", id: approver.userId }] })).id;
  });

  const ask = (actor: StaffActor, chainId: string, title: string) => createRequest(actor, { chainId, title, detail: "", entityType: "", entityId: "" });

  it("accepts only approvers who may decide", async () => {
    const crmRole = await db.role.findUniqueOrThrow({ where: { businessId_key: { businessId, key: "crm_agent" } } });
    await expect(createChain(owner, { name: "CRM signs", steps: [{ kind: "ROLE", id: crmRole.id }] })).rejects.toMatchObject({ fieldErrors: { "steps.0.id": "Choose a role that may decide approvals" } });
    await expect(createChain(owner, { name: "CRM user signs", steps: [{ kind: "USER", id: crm.userId }] })).rejects.toMatchObject({ fieldErrors: { "steps.0.id": "Choose active staff who may decide approvals" } });
    // A valid approver, but the name is taken (the chain made in beforeAll): refused on the name, not the step.
    await expect(createChain(owner, { name: "Approver signs", steps: [{ kind: "USER", id: approver.userId }] })).rejects.toMatchObject({ fieldErrors: { name: "Already in use" } });
    await expect(createChain(owner, { name: "Empty", steps: [] })).rejects.toBeInstanceOf(ZodError);
  });

  it("walks a two-step chain in order and keeps every decision in the history", async () => {
    const ownerRole = await db.role.findUniqueOrThrow({ where: { businessId_key: { businessId, key: "owner" } } });
    const chain = await createChain(owner, { name: "Two signatures", steps: [{ kind: "USER", id: approver.userId }, { kind: "ROLE", id: ownerRole.id }] });
    const request = await ask(requester, chain.id, "New display shelves");
    await expect(decideRequest(owner, request.id, { decision: "APPROVE", position: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideRequest(approver, request.id, { decision: "APPROVE", position: 2 })).rejects.toBeInstanceOf(ConflictError);
    expect(await decideRequest(approver, request.id, { decision: "APPROVE", position: 1, note: "Within budget" })).toEqual({ status: "PENDING" });
    await expect(decideRequest(approver, request.id, { decision: "APPROVE", position: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideRequest(requester, request.id, { decision: "APPROVE", position: 2 })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    expect(await decideRequest(owner, request.id, { decision: "APPROVE", position: 2 })).toEqual({ status: "APPROVED" });
    const view = await getRequest(requester, request.id);
    expect(view).toMatchObject({ status: "APPROVED", isRequester: true, decide: null });
    expect(view.decisions.map((d) => [d.position, d.approved, d.note, d.onBehalfOf])).toEqual([[1, true, "Within budget", null], [2, true, null, null]]);
    expect(await db.auditLog.count({ where: { entityId: request.id, action: "approval.step_approved" } })).toBe(2);
  });

  it("rejects only with a reason and lets only the requester cancel a pending request", async () => {
    const rejected = await ask(requester, approverChain, "Extra courier budget");
    await expect(decideRequest(approver, rejected.id, { decision: "REJECT", position: 1 })).rejects.toBeInstanceOf(ValidationError);
    expect(await decideRequest(approver, rejected.id, { decision: "REJECT", position: 1, note: "Not this month" })).toEqual({ status: "REJECTED" });
    await expect(cancelRequest(requester, rejected.id)).rejects.toBeInstanceOf(ConflictError);
    const pending = await ask(requester, approverChain, "Second printer");
    await expect(cancelRequest(approver, pending.id)).rejects.toBeInstanceOf(NotFoundError);
    await cancelRequest(requester, pending.id);
    await expect(decideRequest(approver, pending.id, { decision: "APPROVE", position: 1 })).rejects.toBeInstanceOf(ConflictError);
  });

  it("lets a delegate decide on the approver's behalf, never on the approver's own request, until revoked", async () => {
    await expect(createDelegation(approver, { toUserId: approver.userId, startsOn: today, endsOn: today })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDelegation(approver, { toUserId: delegate.userId, startsOn: addDays(today, -1), endsOn: today })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDelegation(approver, { toUserId: crm.userId, startsOn: today, endsOn: today })).rejects.toBeInstanceOf(ValidationError);
    await createDelegation(approver, { toUserId: delegate.userId, startsOn: today, endsOn: addDays(today, 3) });

    const request = await ask(requester, approverChain, "Packaging order");
    expect((await listRequests(delegate, { view: "waiting" })).rows.map((r) => r.id)).toContain(request.id);
    expect(await decideRequest(delegate, request.id, { decision: "APPROVE", position: 1 })).toEqual({ status: "APPROVED" });
    expect(await db.approvalDecision.findFirstOrThrow({ where: { requestId: request.id } })).toMatchObject({ decidedById: delegate.userId, onBehalfOfId: approver.userId });
    expect((await getRequest(requester, request.id)).decisions[0]!.onBehalfOf).not.toBeNull();

    // The approver's own request: neither they nor their delegate may decide it.
    const own = await ask(approver, approverChain, "My own expense");
    await expect(decideRequest(approver, own.id, { decision: "APPROVE", position: 1 })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    await expect(decideRequest(delegate, own.id, { decision: "APPROVE", position: 1 })).rejects.toBeInstanceOf(ForbiddenError);

    const delegation = await db.approvalDelegation.findFirstOrThrow({ where: { fromUserId: approver.userId, toUserId: delegate.userId } });
    await revokeDelegation(approver, delegation.id);
    await expect(revokeDelegation(approver, delegation.id)).rejects.toBeInstanceOf(ConflictError);
    const later = await ask(requester, approverChain, "After the revocation");
    await expect(decideRequest(delegate, later.id, { decision: "APPROVE", position: 1 })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
