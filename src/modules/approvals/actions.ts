import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { displayMinor } from "@/lib/big-minor";
import { dateToDay } from "@/lib/calendar-day";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { getEntry, postEntry } from "@/modules/accounting/journal.service";
import { dateColumnKey, ledgerMoney, sumBig } from "@/modules/accounting/rules";
import { moveCommission } from "@/modules/distribution/commission.service";
import { commissionScope, repScope } from "@/modules/distribution/rep-scope";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertLeaveVisible, decideLeave } from "@/modules/hr/hr.service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import type { Permission } from "@/modules/identity/permissions";
import { getPurchaseOrder, placePurchaseOrder } from "@/modules/purchasing/purchasing.service";
import { TRADE_DIRECTION } from "@/modules/trade/rules";
import { getShipment, moveShipment } from "@/modules/trade/trade.service";
import type { RecordState, RecordType } from "./rules";

/**
 * Records an approval can act on (PRD §14). This module knows the record modules; none of them knows
 * approvals, so there is no import cycle. Every effect runs the record's own service function, with its
 * own permission, module and state checks. Paying out a refund is not here: staff confirm that money moved.
 */
type Client = Prisma.TransactionClient;

export interface RecordFacts {
  title: string;
  detail: string;
  state: RecordState;
  updatedAt: Date;
  /** Who wrote the record, or gains from it: they never decide its approval, whoever asked for it. */
  authorIds: string[];
}

const authors = (...ids: (string | null | undefined)[]) => ids.filter((id): id is string => !!id);

export interface RecordAction {
  /** Needed to carry out the decision; the same one the record page asks for. */
  permission: Permission;
  /** What a decision does, in words. */
  effectLabel: string;
  href(id: string): string;
  /** Throws unless the actor may see this record on its own page. */
  assertVisible(actor: StaffActor, id: string): Promise<void>;
  /** What approvers see and decide on; null when the record does not exist. */
  facts(client: Client, businessId: string, id: string): Promise<RecordFacts | null>;
  approve(actor: StaffActor, id: string, note: string): Promise<void>;
  reject?(actor: StaffActor, id: string, note: string): Promise<void>;
}

export const RECORD_ACTIONS: Record<RecordType, RecordAction> = {
  PurchaseOrder: {
    permission: "purchasing.approve",
    effectLabel: "place the purchase order",
    href: (id) => `/admin/purchasing/${id}`,
    assertVisible: async (actor, id) => void (await getPurchaseOrder(actor, id)),
    async facts(client, businessId, id) {
      const po = await client.purchaseOrder.findFirst({ where: { id, businessId }, select: { number: true, status: true, updatedAt: true, createdById: true, supplier: { select: { name: true } }, items: { select: { quantityOrdered: true, unitCostMinor: true } } } });
      if (!po) return null;
      const total = sumBig(po.items.map((i) => BigInt(i.quantityOrdered) * BigInt(i.unitCostMinor)));
      return {
        title: `Place ${po.number}`,
        detail: `Purchase order ${po.number} to ${po.supplier.name}: ${po.items.length} ${po.items.length === 1 ? "item" : "items"}, ${ledgerMoney(total)}.`,
        state: po.status === "DRAFT" ? "ready" : po.status === "CANCELLED" ? "closed" : "done",
        updatedAt: po.updatedAt,
        authorIds: authors(po.createdById),
      };
    },
    approve: (actor, id) => placePurchaseOrder(actor, id),
  },
  LeaveRequest: {
    permission: "hr.approve",
    effectLabel: "approve or reject the leave request",
    href: () => "/admin/hr/leave",
    assertVisible: assertLeaveVisible,
    async facts(client, businessId, id) {
      const leave = await client.leaveRequest.findFirst({ where: { id, businessId }, select: { status: true, leaveType: true, startsOn: true, endsOn: true, updatedAt: true, employee: { select: { name: true, code: true, userId: true } } } });
      if (!leave) return null;
      const dates = `${dateToDay(leave.startsOn)} to ${dateToDay(leave.endsOn)}`;
      return {
        title: `Leave of ${leave.employee.name}`,
        // The employee's own reason stays on the HR record.
        detail: `${leave.employee.name} (${leave.employee.code}): ${leave.leaveType}, ${dates}.`,
        state: leave.status === "PENDING" ? "ready" : leave.status === "APPROVED" ? "done" : leave.status === "REJECTED" ? "rejected" : "closed",
        updatedAt: leave.updatedAt,
        authorIds: authors(leave.employee.userId),
      };
    },
    approve: async (actor, id, note) => void (await decideLeave(actor, id, { decision: "APPROVED", note })),
    reject: async (actor, id, note) => void (await decideLeave(actor, id, { decision: "REJECTED", note })),
  },
  JournalEntry: {
    permission: "accounting.post",
    effectLabel: "post the journal entry",
    href: (id) => `/admin/accounts/journal/${id}`,
    assertVisible: async (actor, id) => void (await getEntry(actor, id)),
    async facts(client, businessId, id) {
      const entry = await client.journalEntry.findFirst({ where: { id, businessId }, select: { number: true, memo: true, status: true, entryDate: true, updatedAt: true, createdById: true, journalLines: { select: { debitMinor: true, creditMinor: true, account: { select: { code: true, name: true } } } } } });
      if (!entry) return null;
      const lines = entry.journalLines.slice(0, 30).map((l) => (l.debitMinor > 0n ? `Dr ${l.account.code} ${l.account.name} ${ledgerMoney(l.debitMinor)}` : `Cr ${l.account.code} ${l.account.name} ${ledgerMoney(l.creditMinor)}`));
      if (entry.journalLines.length > lines.length) lines.push(`and ${entry.journalLines.length - lines.length} more lines`);
      return {
        title: `Post ${entry.number}`,
        detail: [`${entry.number}, ${dateColumnKey(entry.entryDate)}: ${entry.memo}`, ...lines].join("\n").slice(0, 4000),
        state: entry.status === "DRAFT" ? "ready" : "done",
        updatedAt: entry.updatedAt,
        authorIds: authors(entry.createdById),
      };
    },
    approve: async (actor, id) => void (await postEntry(actor, id)),
  },
  CommissionEntry: {
    permission: "commissions.approve",
    effectLabel: "approve the commission",
    href: () => "/admin/sales-reps/commissions",
    async assertVisible(actor, id) {
      assertCan(actor, "distribution.view");
      await assertModuleEnabled(actor.businessId, "sales-reps");
      const found = await db.commissionEntry.findFirst({ where: { id, businessId: actor.businessId, AND: [commissionScope(await repScope(actor))] }, select: { id: true } });
      if (!found) throw new NotFoundError("Commission");
    },
    async facts(client, businessId, id) {
      const entry = await client.commissionEntry.findFirst({ where: { id, businessId }, select: { status: true, amountMinor: true, baseMinor: true, updatedAt: true, salesRep: { select: { code: true, userId: true, user: { select: { name: true } } } }, order: { select: { number: true, currency: true } } } });
      if (!entry) return null;
      return {
        title: `Commission of ${entry.salesRep.user.name} on ${entry.order.number}`,
        detail: `${entry.salesRep.user.name} (${entry.salesRep.code}), order ${entry.order.number}: ${formatMoney(entry.amountMinor, entry.order.currency)} on ${formatMoney(entry.baseMinor, entry.order.currency)}.`,
        state: entry.status === "ACCRUED" ? "ready" : entry.status === "REVERSED" ? "closed" : "done",
        updatedAt: entry.updatedAt,
        authorIds: authors(entry.salesRep.userId),
      };
    },
    approve: (actor, id) => moveCommission(actor, id, { to: "APPROVED" }),
  },
  ImportExportShipment: {
    permission: "trade.manage",
    effectLabel: "start the shipment",
    href: (id) => `/admin/import-export/${id}`,
    assertVisible: async (actor, id) => void (await getShipment(actor, id)),
    async facts(client, businessId, id) {
      const s = await client.importExportShipment.findFirst({
        where: { id, businessId },
        select: { number: true, direction: true, status: true, currency: true, goodsValueMinor: true, counterparty: true, updatedAt: true, createdById: true, supplier: { select: { name: true } }, purchaseOrder: { select: { number: true } }, lcDocumentReferences: { select: { lcNumber: true, bankName: true } } },
      });
      if (!s) return null;
      const lcs = s.lcDocumentReferences.slice(0, 10).map((l) => `${l.lcNumber} (${l.bankName})`).join(", ");
      return {
        title: `Start ${s.number}`,
        detail: [`${TRADE_DIRECTION[s.direction]} ${s.number}, ${s.supplier?.name ?? s.counterparty ?? "no counterparty"}: goods ${formatMoney(displayMinor(s.goodsValueMinor), s.currency)}.`, s.purchaseOrder ? `Purchase order ${s.purchaseOrder.number}.` : null, lcs ? `LC references: ${lcs}.` : null].filter(Boolean).join("\n").slice(0, 4000),
        state: s.status === "DRAFT" ? "ready" : s.status === "CANCELLED" ? "closed" : "done",
        updatedAt: s.updatedAt,
        authorIds: authors(s.createdById),
      };
    },
    approve: (actor, id, note) => moveShipment(actor, id, { to: "IN_PROGRESS", reason: note.slice(0, 300) }),
  },
};
