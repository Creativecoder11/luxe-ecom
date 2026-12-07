import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { can, type StaffActor } from "@/modules/identity/actor";
import { assertReport } from "./access";
import { ratioPercent } from "./definitions";
import type { ReportResult, ReportValue } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { assigneeScopeSql, NON_REVENUE, num, orderFilters, orderScopeSql, tenths, ts, within } from "./sql";

const STAGES = ["NEW", "CONTACTED", "QUALIFIED", "WON", "LOST"] as const;
const STAGE_LABEL: Record<(typeof STAGES)[number], string> = { NEW: "New", CONTACTED: "Contacted", QUALIFIED: "Qualified", WON: "Won", LOST: "Lost" };
const OPEN_TICKETS = ["OPEN", "PENDING_CUSTOMER"];

interface TicketRow {
  assignee: string | null;
  created: bigint;
  answered: bigint;
  met: bigint;
  overdue: bigint;
  hours: number | null;
}

interface ResolvedRow {
  assignee: string | null;
  k: bigint;
  hours: number | null;
}

/** Ticket figures need support.view as well; without it those figures are left out and the page says so. */
export async function getCrmReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "crm");
  const businessId = actor.businessId;
  const { start, end } = f.period;
  const support = can(actor, "support.view");
  const [onLead, onWork, orderScope] = await Promise.all([
    assigneeScopeSql(actor, 'l."assigneeId"', f.agentId),
    assigneeScopeSql(actor, 't."assigneeId"', f.agentId),
    orderScopeSql(actor),
  ]);
  const now = new Date();
  const [leads, tasks, buyers, tickets, resolved] = await Promise.all([
    db.$queryRaw<{ assignee: string | null; stage: string; k: bigint }[]>`
      SELECT l."assigneeId" AS assignee, l.stage::text AS stage, COUNT(*) AS k FROM leads l
      WHERE l."businessId" = ${businessId} ${within('l."createdAt"', start, end)} ${onLead} GROUP BY 1, 2`,
    db.$queryRaw<{ assignee: string; due: bigint; completed: bigint; overdue: bigint }[]>`
      SELECT t."assigneeId" AS assignee, COUNT(*) AS due,
             COUNT(*) FILTER (WHERE t.status::text = 'COMPLETED') AS completed,
             COUNT(*) FILTER (WHERE t.status::text IN ('OPEN', 'IN_PROGRESS') AND t."dueAt" < ${ts(now)}::timestamp) AS overdue
      FROM follow_up_tasks t
      WHERE t."businessId" = ${businessId} AND t.status::text <> 'CANCELLED' ${within('t."dueAt"', start, end)} ${onWork} GROUP BY 1`,
    db.$queryRaw<{ buyers: bigint; repeaters: bigint }[]>`
      SELECT COUNT(*) AS buyers, COUNT(*) FILTER (WHERE total >= 2) AS repeaters FROM (
        SELECT o."customerId",
               COUNT(*) AS total,
               BOOL_OR(${start ? Prisma.sql`o."placedAt" >= ${ts(start)}::timestamp` : Prisma.sql`TRUE`} ${f.agentId ? orderFilters({ agentId: f.agentId }) : Prisma.empty}) AS in_period
        FROM orders o
        WHERE o."businessId" = ${businessId} AND o.status::text <> ALL(${NON_REVENUE}) AND o."placedAt" < ${ts(end)}::timestamp ${orderScope}
        GROUP BY o."customerId") c
      WHERE c.in_period`,
    support
      ? db.$queryRaw<TicketRow[]>`
          SELECT t."assigneeId" AS assignee, COUNT(*) AS created,
                 COUNT(*) FILTER (WHERE t."firstResponseAt" IS NOT NULL) AS answered,
                 COUNT(*) FILTER (WHERE t."firstResponseAt" <= t."slaDueAt") AS met,
                 COUNT(*) FILTER (WHERE t."firstResponseAt" IS NULL AND t.status::text = ANY(${OPEN_TICKETS}) AND t."slaDueAt" < ${ts(now)}::timestamp) AS overdue,
                 (AVG(EXTRACT(EPOCH FROM (t."firstResponseAt" - t."createdAt")) / 3600))::float8 AS hours
          FROM support_tickets t
          WHERE t."businessId" = ${businessId} ${within('t."createdAt"', start, end)} ${onWork} GROUP BY 1`
      : Promise.resolve<TicketRow[]>([]),
    support
      ? db.$queryRaw<ResolvedRow[]>`
          SELECT t."assigneeId" AS assignee, COUNT(*) AS k, (AVG(EXTRACT(EPOCH FROM (t."resolvedAt" - t."createdAt")) / 3600))::float8 AS hours
          FROM support_tickets t
          WHERE t."businessId" = ${businessId} AND t."resolvedAt" IS NOT NULL ${within('t."resolvedAt"', start, end)} ${onWork} GROUP BY 1`
      : Promise.resolve<ResolvedRow[]>([]),
  ]);

  const stageCount = (stage: string, rows = leads) => rows.filter((l) => l.stage === stage).reduce((n, l) => n + num(l.k), 0);
  const leadTotal = leads.reduce((n, l) => n + num(l.k), 0);
  const won = stageCount("WON");
  const due = tasks.reduce((n, t) => n + num(t.due), 0);
  const completed = tasks.reduce((n, t) => n + num(t.completed), 0);
  const ticketTotals = tickets.reduce(
    (a, t) => ({ created: a.created + num(t.created), answered: a.answered + num(t.answered), met: a.met + num(t.met), overdue: a.overdue + num(t.overdue), hours: a.hours + (t.hours ?? 0) * num(t.answered) }),
    { created: 0, answered: 0, met: 0, overdue: 0, hours: 0 },
  );
  const resolvedCount = resolved.reduce((n, r) => n + num(r.k), 0);
  const resolvedHours = resolved.reduce((n, r) => n + (r.hours ?? 0) * num(r.k), 0);
  const average = (hours: number, count: number) => tenths(count ? hours / count : null);

  const agentIds = [...new Set([...leads.map((l) => l.assignee), ...tasks.map((t) => t.assignee), ...tickets.map((t) => t.assignee), ...resolved.map((r) => r.assignee)])];
  const users = await db.user.findMany({ where: { id: { in: agentIds.filter((id): id is string => id !== null) } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  const agents = agentIds
    .map((id) => {
      const mine = leads.filter((l) => l.assignee === id);
      const task = tasks.find((t) => t.assignee === id);
      const ticket = tickets.find((t) => t.assignee === id);
      const done = resolved.find((r) => r.assignee === id);
      const name = id ? (names.get(id) ?? "Former staff") : "Unassigned";
      const ticketCells: Record<string, ReportValue> = support ? { tickets: num(ticket?.created), response: tenths(ticket?.hours), resolved: num(done?.k), resolution: tenths(done?.hours) } : {};
      const cells: Record<string, ReportValue> = {
        agent: name,
        leads: mine.reduce((n, l) => n + num(l.k), 0),
        won: stageCount("WON", mine),
        due: num(task?.due),
        completed: num(task?.completed),
        overdue: num(task?.overdue),
        ...ticketCells,
      };
      return { key: id ?? "unassigned", name, cells };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    metrics: [
      { metric: "leads", value: leadTotal, format: "count" },
      { metric: "leadWinRate", value: ratioPercent(won, won + stageCount("LOST")), format: "percent" },
      { metric: "followUps", value: ratioPercent(completed, due), format: "percent", note: `${completed} of ${due} due` },
      { metric: "repeatBuyers", value: ratioPercent(num(buyers[0]?.repeaters), num(buyers[0]?.buyers)), format: "percent", note: `${num(buyers[0]?.repeaters)} of ${num(buyers[0]?.buyers)} customers` },
      ...(support
        ? ([
            { metric: "firstResponse", value: average(ticketTotals.hours, ticketTotals.answered), format: "hours", note: `${ticketTotals.answered} of ${ticketTotals.created} tickets answered` },
            { metric: "slaMet", value: ratioPercent(ticketTotals.met, ticketTotals.answered + ticketTotals.overdue), format: "percent" },
            { metric: "resolution", value: average(resolvedHours, resolvedCount), format: "hours", note: `${resolvedCount} tickets resolved` },
          ] as const)
        : []),
    ],
    charts: leadTotal > 0 ? [{ title: "Leads by stage", kind: "bar", format: "count", labels: STAGES.map((s) => STAGE_LABEL[s]), series: [{ key: "leads", label: "Leads", values: STAGES.map((s) => stageCount(s)) }] }] : [],
    tables: [
      {
        key: "stages",
        title: "Leads by stage",
        columns: [
          { key: "stage", label: "Stage", format: "text" },
          { key: "leads", label: "Leads", format: "count" },
          { key: "share", label: "Share", format: "percent" },
        ],
        rows: leadTotal > 0 ? STAGES.map((s) => ({ key: s, cells: { stage: STAGE_LABEL[s], leads: stageCount(s), share: ratioPercent(stageCount(s), leadTotal) } })) : [],
        total: { stage: "Total", leads: leadTotal, share: null },
        emptyText: "No leads in this period.",
      },
      {
        key: "agents",
        title: "By agent (assignee)",
        columns: [
          { key: "agent", label: "Agent", format: "text" },
          { key: "leads", label: "Leads", format: "count" },
          { key: "won", label: "Won", format: "count" },
          { key: "due", label: "Follow-ups due", format: "count" },
          { key: "completed", label: "Completed", format: "count" },
          { key: "overdue", label: "Overdue", format: "count" },
          ...(support
            ? ([
                { key: "tickets", label: "Tickets", format: "count" },
                { key: "response", label: "Average first response", format: "hours" },
                { key: "resolved", label: "Resolved", format: "count" },
                { key: "resolution", label: "Average resolution", format: "hours" },
              ] as const)
            : []),
        ],
        rows: agents.map(({ key, cells }) => ({ key, cells })),
        emptyText: "Nothing was assigned in this period.",
      },
    ],
    notes: [
      "Times are clock hours, including nights and weekends.",
      ...(f.agentId ? ["For one agent, repeat buyers are customers whose order in the period was entered by that agent."] : []),
      ...(support ? [] : ["Ticket figures are hidden because your role cannot view support tickets (support.view)."]),
    ],
  };
}
