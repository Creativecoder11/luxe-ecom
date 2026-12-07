import "server-only";
import { z } from "zod";
import type { ConsentChannel, ConsentPurpose, IdentityType, Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertCustomerInScope, linkScope, scopedAssignees } from "@/modules/identity/scope";
import { ORDER_STATUS_LABEL, SOURCE_LABEL } from "@/modules/orders/labels";
import { maskEmail, mergeTimeline, normalizeIdentity, type TimelineEvent } from "./rules";

type Tx = Prisma.TransactionClient;

export const CUSTOMERS_PAGE_SIZE = 50;
export const TAG_TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export const CONSENT_CHANNELS: readonly ConsentChannel[] = ["SMS", "EMAIL", "PHONE"];
export const CONSENT_PURPOSES: readonly ConsentPurpose[] = ["TRANSACTIONAL", "MARKETING"];
const NOT_SALES = ["DRAFT", "CANCELLED"] as const;

/** Contact details are masked unless the actor holds customers.pii (MVP 9). */
function contactView(actor: StaffActor, c: { phoneE164: string; email: string | null }) {
  const pii = can(actor, "customers.pii");
  return { phoneDisplay: pii ? c.phoneE164 : maskPhone(c.phoneE164), emailDisplay: c.email ? (pii ? c.email : maskEmail(c.email)) : null, pii };
}

export interface CustomerFilters {
  q?: string;
  tag?: string;
  page?: number;
}

/** List filters as a query (shared by the list and the CSV export). */
export function customerWhere(actor: StaffActor, filters: CustomerFilters): Prisma.CustomerWhereInput {
  const q = filters.q?.trim();
  const phone = q ? normalizeBdMobile(q) : null;
  const or: Prisma.CustomerWhereInput[] = [];
  if (q) {
    or.push({ name: { contains: q, mode: "insensitive" } });
    // Searching contact details is only allowed for staff who may see them.
    if (can(actor, "customers.pii")) {
      or.push({ email: { contains: q, mode: "insensitive" } }, { identities: { some: { value: { contains: q.toLowerCase() } } } });
      or.push(phone?.ok ? { phoneE164: phone.e164 } : { phoneE164: { contains: q.replace(/\D/g, "").replace(/^0/, "") || q } });
    } else if (phone?.ok) or.push({ phoneE164: phone.e164 });
  }
  return {
    businessId: actor.businessId,
    ...(or.length ? { OR: or } : {}),
    ...(filters.tag ? { tags: { some: { tag: { name: filters.tag } } } } : {}),
  };
}

export async function listCustomers(actor: StaffActor, filters: CustomerFilters) {
  assertCan(actor, "customers.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const scope = await linkScope(actor);
  const where: Prisma.CustomerWhereInput = { AND: [customerWhere(actor, filters), scope.customer] };
  const [rows, total, tags] = await Promise.all([
    db.customer.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * CUSTOMERS_PAGE_SIZE,
      take: CUSTOMERS_PAGE_SIZE,
      include: {
        tags: { include: { tag: true } },
        _count: { select: { orders: { where: scope.order }, tickets: { where: scope.assigned } } },
        orders: { where: scope.order, orderBy: { placedAt: "desc" }, take: 1, select: { placedAt: true, number: true } },
      },
    }),
    db.customer.count({ where }),
    db.customerTag.findMany({ where: { businessId: actor.businessId }, orderBy: { name: "asc" } }),
  ]);
  const spent = await db.order.groupBy({ by: ["customerId"], where: { AND: [{ customerId: { in: rows.map((r) => r.id) }, status: { notIn: [...NOT_SALES] } }, scope.order] }, _sum: { totalMinor: true } });
  return {
    rows: rows.map((c) => ({ ...c, ...contactView(actor, c), spentMinor: spent.find((s) => s.customerId === c.id)?._sum.totalMinor ?? 0 })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / CUSTOMERS_PAGE_SIZE)),
    tags,
  };
}

/**
 * Customer 360 (WP5.1): profile, contact, tags, identities, consent, orders and one merged timeline. Limited staff see
 * the orders, calls, tickets, follow-ups and leads in their scope only, and figures made of those.
 */
export async function getCustomer360(actor: StaffActor, id: string) {
  assertCan(actor, "customers.view");
  await assertCustomerInScope(actor, id);
  const [scope, assignees] = await Promise.all([linkScope(actor), scopedAssignees(actor)]);
  const c = await db.customer.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      user: { select: { id: true, email: true, createdAt: true } },
      addresses: { orderBy: { isDefault: "desc" } },
      tags: { include: { tag: true } },
      identities: { orderBy: { createdAt: "asc" } },
      consents: true,
      consentLogs: { orderBy: { createdAt: "desc" }, take: 50 },
      notes: { orderBy: { createdAt: "desc" }, take: 100 },
      orders: {
        where: scope.order,
        orderBy: { placedAt: "desc" },
        take: 100,
        select: { id: true, number: true, status: true, source: true, totalMinor: true, currency: true, placedAt: true, history: { orderBy: { createdAt: "asc" }, select: { toStatus: true, createdAt: true, note: true, fromStatus: true } }, returns: { select: { id: true, number: true, status: true, createdAt: true, reason: true } } },
      },
      calls: { where: assignees ? { agentId: { in: assignees } } : {}, orderBy: { createdAt: "desc" }, take: 100 },
      tickets: { where: scope.assigned, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, number: true, subject: true, status: true, priority: true, createdAt: true } },
      tasks: { where: scope.assigned, orderBy: { dueAt: "asc" }, take: 50, include: { assignee: { select: { name: true } } } },
      leads: { where: scope.assigned, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, number: true, stage: true, interest: true, createdAt: true } },
    },
  });
  if (!c) throw new NotFoundError("Customer");
  const credit = await db.returnRequest.aggregate({ where: { businessId: actor.businessId, status: "COMPLETED", resolution: "STORE_CREDIT", order: { AND: [{ customerId: c.id }, scope.order] } }, _sum: { refundMinor: true } });
  const view = contactView(actor, c);
  const sales = c.orders.filter((o) => !(NOT_SALES as readonly string[]).includes(o.status));
  const delivered = c.orders.filter((o) => o.status === "DELIVERED" || o.status === "PARTIALLY_RETURNED").length;
  const finished = c.orders.filter((o) => ["DELIVERED", "PARTIALLY_RETURNED", "CANCELLED", "DELIVERY_FAILED", "RETURNED"].includes(o.status)).length;

  const money = (m: number, cur = "BDT") => formatMoney(m, cur);
  const timeline: TimelineEvent[] = mergeTimeline([
    c.orders.map((o) => ({ at: o.placedAt, kind: "order", title: `Order ${o.number} placed (${SOURCE_LABEL[o.source]})`, detail: money(o.totalMinor, o.currency), href: `/admin/orders/${o.id}` })),
    c.orders.flatMap((o) => o.history.filter((h) => h.fromStatus !== null).map((h) => ({ at: h.createdAt, kind: "order_status" as const, title: `${o.number}: ${ORDER_STATUS_LABEL[h.toStatus]}`, detail: h.note, href: `/admin/orders/${o.id}` }))),
    c.orders.flatMap((o) => o.returns.map((r) => ({ at: r.createdAt, kind: "return" as const, title: `Return ${r.number} for ${o.number}`, detail: r.reason, href: `/admin/returns/${r.id}` }))),
    c.notes.map((n) => ({ at: n.createdAt, kind: "note", title: `Note by ${n.authorName}`, detail: n.body })),
    c.calls.map((k) => ({ at: k.createdAt, kind: "call", title: `${k.direction === "INBOUND" ? "Inbound" : "Outbound"} call · ${k.disposition.replace(/_/g, " ").toLowerCase()}`, detail: [k.agentName, k.summary].filter(Boolean).join(" · ") })),
    c.tickets.map((t) => ({ at: t.createdAt, kind: "ticket", title: `Ticket ${t.number}: ${t.subject}`, detail: t.status.replace(/_/g, " ").toLowerCase(), href: `/admin/support/${t.id}` })),
    c.tasks.map((t) => ({ at: t.createdAt, kind: "task", title: `Follow-up: ${t.title}`, detail: `${t.assignee.name} · ${t.status.replace(/_/g, " ").toLowerCase()}` })),
    c.leads.map((l) => ({ at: l.createdAt, kind: "lead", title: `Lead ${l.number}: ${l.interest}`, detail: l.stage.toLowerCase(), href: `/admin/crm/leads?stage=all&q=${l.number}` })),
    c.consentLogs.map((l) => ({ at: l.createdAt, kind: "consent", title: `${l.granted ? "Allowed" : "Withdrew"} ${l.purpose.toLowerCase()} ${l.channel}`, detail: l.source })),
    [{ at: c.createdAt, kind: "customer", title: "Customer record created", detail: c.userId ? "Linked to a registered account" : null }],
  ]);

  return {
    ...c,
    ...view,
    identities: c.identities.map((i) => ({ ...i, valueDisplay: view.pii ? i.value : i.type === "PHONE" ? maskPhone(i.value) : i.type === "EMAIL" ? maskEmail(i.value) : "•••" })),
    addresses: view.pii ? c.addresses : c.addresses.map((a) => ({ ...a, addressLine: "•••", phoneE164: maskPhone(a.phoneE164) })),
    stats: {
      orders: c.orders.length,
      spentMinor: sales.reduce((n, o) => n + o.totalMinor, 0),
      /** Issued on completed returns. Not a balance: spending it is not recorded anywhere yet. */
      storeCreditIssuedMinor: credit._sum.refundMinor ?? 0,
      deliveryRate: finished ? Math.round((delivered / finished) * 100) : null,
      firstOrderAt: c.orders.at(-1)?.placedAt ?? null,
      lastOrderAt: c.orders[0]?.placedAt ?? null,
    },
    timeline,
  };
}

const profileSchema = z.object({
  name: z.string().trim().min(2, "Enter the customer's name").max(120),
  /** Left out when the form does not show the email (no customers.pii): the stored one is kept. */
  email: z.union([z.literal(""), z.email("Enter a valid email")]).optional(),
  type: z.enum(["RETAIL", "WHOLESALE"]),
});

/** Edits name, email and type. The phone is the dedup key and is changed by adding identities, not edited here. */
export async function updateCustomerProfileByStaff(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const input = profileSchema.parse(raw);
  await assertCustomerInScope(actor, id);
  return db.$transaction(async (tx) => {
    const c = await tx.customer.findFirst({ where: { id, businessId: actor.businessId } });
    if (!c) throw new NotFoundError("Customer");
    // Editing contact data you cannot see would be blind: require customers.pii to change the email.
    const email = input.email === undefined ? c.email : input.email || null;
    if (email !== c.email && !can(actor, "customers.pii")) throw new ValidationError("You need permission to see contact details to change the email.", { email: "Not allowed" });
    await tx.customer.update({ where: { id }, data: { name: input.name, email, type: input.type } });
    await recordAudit(tx, actor, { action: "customer.updated", entityType: "Customer", entityId: id, before: { name: c.name, email: c.email, type: c.type }, after: { name: input.name, email, type: input.type } });
  });
}

const noteSchema = z.object({ body: z.string().trim().min(1, "Write a note").max(2000) });

export async function addCustomerNote(actor: StaffActor, customerId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const { body } = noteSchema.parse(raw);
  await assertCustomerInScope(actor, customerId);
  return db.$transaction(async (tx) => {
    await assertCustomer(tx, actor, customerId);
    const note = await tx.customerNote.create({ data: { customerId, authorId: actor.userId, authorName: actor.name, body } });
    await recordAudit(tx, actor, { action: "customer.note_added", entityType: "Customer", entityId: customerId, after: { noteId: note.id } });
    return note;
  });
}

async function assertCustomer(tx: Tx, actor: StaffActor, customerId: string) {
  const c = await tx.customer.findFirst({ where: { id: customerId, businessId: actor.businessId }, select: { id: true, name: true } });
  if (!c) throw new NotFoundError("Customer");
  return c;
}

const tagsSchema = z.object({ tags: z.array(z.string().trim().min(1).max(40)).max(20) });

/** Replaces the customer's tags; unknown tag names are created (business-wide, neutral tone). */
export async function setCustomerTags(actor: StaffActor, customerId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const names = [...new Set(tagsSchema.parse(raw).tags.map((t) => t.replace(/\s+/g, " ")))];
  await assertCustomerInScope(actor, customerId);
  return db.$transaction(async (tx) => {
    await assertCustomer(tx, actor, customerId);
    const tags = [];
    for (const name of names) {
      tags.push(await tx.customerTag.upsert({ where: { businessId_name: { businessId: actor.businessId, name } }, create: { businessId: actor.businessId, name }, update: {} }));
    }
    const before = await tx.customerTagAssignment.findMany({ where: { customerId }, include: { tag: true } });
    await tx.customerTagAssignment.deleteMany({ where: { customerId } });
    if (tags.length) await tx.customerTagAssignment.createMany({ data: tags.map((t) => ({ customerId, tagId: t.id })) });
    await recordAudit(tx, actor, { action: "customer.tags_set", entityType: "Customer", entityId: customerId, before: before.map((b) => b.tag.name), after: names });
  });
}

const identitySchema = z.object({ type: z.enum(["PHONE", "EMAIL", "FACEBOOK"]), value: z.string().max(300), verified: z.boolean().optional().default(false) });

/**
 * Adds another phone, email or Facebook profile to a customer. Refuses when the identity already
 * belongs to another customer (or is another customer's primary phone): no duplicates (FR-CRM-01).
 */
export async function addCustomerIdentity(actor: StaffActor, customerId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  assertCan(actor, "customers.pii");
  const input = identitySchema.parse(raw);
  const n = normalizeIdentity(input.type as IdentityType, input.value);
  if (!n.ok) throw new ValidationError(n.error, { value: n.error });
  await assertCustomerInScope(actor, customerId);
  return db.$transaction(async (tx) => {
    const customer = await assertCustomer(tx, actor, customerId);
    const owner = await tx.customerIdentity.findUnique({ where: { businessId_type_value: { businessId: actor.businessId, type: input.type, value: n.value } }, select: { customerId: true } });
    const primary = input.type === "PHONE" ? await tx.customer.findUnique({ where: { businessId_phoneE164: { businessId: actor.businessId, phoneE164: n.value } }, select: { id: true } }) : null;
    const otherId = (owner && owner.customerId !== customer.id ? owner.customerId : null) ?? (primary && primary.id !== customer.id ? primary.id : null);
    if (otherId) throw new ConflictError("This contact already belongs to another customer record. Open that record instead of adding it here.");
    if (owner || primary) return null; // already this customer's
    const identity = await tx.customerIdentity.create({ data: { businessId: actor.businessId, customerId, type: input.type, value: n.value, verified: input.verified } });
    await recordAudit(tx, actor, { action: "customer.identity_added", entityType: "Customer", entityId: customerId, after: { type: input.type, identityId: identity.id } });
    return identity;
  });
}

export async function removeCustomerIdentity(actor: StaffActor, customerId: string, identityId: string) {
  assertCan(actor, "customers.manage");
  assertCan(actor, "customers.pii");
  await assertCustomerInScope(actor, customerId);
  return db.$transaction(async (tx) => {
    const identity = await tx.customerIdentity.findFirst({ where: { id: identityId, customerId, businessId: actor.businessId } });
    if (!identity) throw new NotFoundError("Contact");
    await tx.customerIdentity.delete({ where: { id: identity.id } });
    await recordAudit(tx, actor, { action: "customer.identity_removed", entityType: "Customer", entityId: customerId, before: { type: identity.type, identityId } });
  });
}

/** Writes the current consent and its append-only log entry (inside the caller's transaction). */
export async function writeConsent(
  tx: Tx,
  input: { customerId: string; channel: ConsentChannel; purpose: ConsentPurpose; granted: boolean; source: string; actor: { type: "STAFF" | "CUSTOMER" | "SYSTEM"; id: string | null } },
) {
  const current = await tx.customerConsent.findUnique({ where: { customerId_channel_purpose: { customerId: input.customerId, channel: input.channel, purpose: input.purpose } } });
  if (current && current.granted === input.granted) return false;
  await tx.customerConsent.upsert({
    where: { customerId_channel_purpose: { customerId: input.customerId, channel: input.channel, purpose: input.purpose } },
    create: { customerId: input.customerId, channel: input.channel, purpose: input.purpose, granted: input.granted, source: input.source },
    update: { granted: input.granted, source: input.source },
  });
  await tx.consentLog.create({ data: { customerId: input.customerId, channel: input.channel, purpose: input.purpose, granted: input.granted, source: input.source, actorType: input.actor.type, actorId: input.actor.id } });
  return true;
}

const consentSchema = z.object({
  channel: z.enum(["SMS", "EMAIL", "PHONE"]),
  purpose: z.enum(["TRANSACTIONAL", "MARKETING"]),
  granted: z.boolean(),
  /** How the customer told us (e.g. "Phone call 25 Nov"). Required for an audit trail. */
  source: z.string().trim().min(3, "Say how the customer told you").max(120),
});

/** Staff record a consent the customer gave or withdrew (phone call, in person…). */
export async function recordConsentByStaff(actor: StaffActor, customerId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const input = consentSchema.parse(raw);
  await assertCustomerInScope(actor, customerId);
  return db.$transaction(async (tx) => {
    await assertCustomer(tx, actor, customerId);
    const changed = await writeConsent(tx, { customerId, ...input, source: `Staff: ${input.source}`, actor: { type: "STAFF", id: actor.userId } });
    if (changed) await recordAudit(tx, actor, { action: "customer.consent_changed", entityType: "Customer", entityId: customerId, after: input });
  });
}

/** Active staff who can be assigned work (tasks, leads, tickets). */
export async function listAssignableStaff(actor: StaffActor) {
  assertCan(actor, "customers.view");
  const staff = await db.staffMember.findMany({ where: { businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true, user: { select: { name: true } }, role: { select: { name: true } } }, orderBy: { user: { name: "asc" } } });
  return staff.map((s) => ({ id: s.userId, name: s.user.name, role: s.role.name }));
}

/** Finds the customer for a phone number (primary phone, then extra identities). */
export async function findCustomerByPhone(client: Tx | typeof db, businessId: string, phoneE164: string) {
  const primary = await client.customer.findUnique({ where: { businessId_phoneE164: { businessId, phoneE164 } }, select: { id: true, name: true } });
  if (primary) return primary;
  const identity = await client.customerIdentity.findUnique({ where: { businessId_type_value: { businessId, type: "PHONE", value: phoneE164 } }, select: { customer: { select: { id: true, name: true, businessId: true } } } });
  return identity?.customer.businessId === businessId ? { id: identity.customer.id, name: identity.customer.name } : null;
}
