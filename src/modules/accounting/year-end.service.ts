import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting, lockLedgerSetup } from "./access";
import { loadAccountMap } from "./account.service";
import { createEntryTx, postEntryTx } from "./journal.service";
import { openingDateKey } from "./opening-date";
import { closePeriodTx } from "./period.service";
import { SOURCE_LABEL, SOURCE_TYPES, YEAR_END_SOURCE } from "./posting-rules";
import { describeDocuments, findUnposted, type UnpostedDocument } from "./posting.service";
import { addDays, businessDateKey, dateColumnKey, isDateKey, parseDateKey, sumBig, type LedgerLine } from "./rules";
import { closingEntry, fiscalYearPeriods, suggestedYear, yearEndChecks, yearEndSourceId, yearOptions, type PeriodFacts, type YearRange } from "./year-end.rules";

type Client = Prisma.TransactionClient;

/** Unposted documents named on the page; the rest is counted by kind. */
const LISTED_DOCUMENTS = 100;
const EARLIEST_DAY = "2000-01-01";

const notReversed = (businessId: string) => ({ businessId, sourceType: YEAR_END_SOURCE, status: "POSTED", reversedBy: { is: null } }) satisfies Prisma.JournalEntryWhereInput;

async function loadPeriods(client: Client, businessId: string): Promise<PeriodFacts[]> {
  const rows = await client.fiscalPeriod.findMany({ where: { businessId }, orderBy: { startsOn: "asc" } });
  return rows.map((p) => ({ id: p.id, name: p.name, startsOn: dateColumnKey(p.startsOn), endsOn: dateColumnKey(p.endsOn), status: p.status }));
}

async function latestClosedEnd(client: Client, businessId: string): Promise<string | null> {
  const entry = await client.journalEntry.findFirst({ where: notReversed(businessId), orderBy: { entryDate: "desc" }, select: { entryDate: true } });
  return entry ? dateColumnKey(entry.entryDate) : null;
}

async function accountSums(client: Client, businessId: string, endsOn: string) {
  const accounts = await client.accountingAccount.findMany({ where: { businessId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } });
  const sums = await client.journalLine.groupBy({ by: ["accountId"], where: { entry: { businessId, status: "POSTED", entryDate: { lte: parseDateKey(endsOn)! } } }, _sum: { debitMinor: true, creditMinor: true } });
  const byId = new Map(sums.map((s) => [s.accountId, s._sum]));
  return accounts.map((a) => ({ ...a, accountId: a.id, debit: byId.get(a.id)?.debitMinor ?? 0n, credit: byId.get(a.id)?.creditMinor ?? 0n }));
}

/** Identifies the list of unposted documents that a person has seen. */
const listDigest = (documents: readonly UnpostedDocument[]) => createHash("sha256").update(documents.map((d) => `${d.type}:${d.id}`).sort().join("\n")).digest("hex").slice(0, 32);

/** Everything the closing needs, read through one client: the page and the posting transaction share it. */
async function evaluate(client: Client, businessId: string, year: YearRange) {
  const all = await loadPeriods(client, businessId);
  const found = fiscalYearPeriods(all, year);
  if (!found.ok) throw new ValidationError(found.reason);
  const previousEnd = await latestClosedEnd(client, businessId);
  const drafts = await client.journalEntry.findMany({ where: { businessId, status: "DRAFT", entryDate: { gte: parseDateKey(year.startsOn)!, lte: parseDateKey(year.endsOn)! } }, select: { entryDate: true } });
  const draftsByPeriod = new Map(found.periods.map((p) => [p.id, drafts.filter((d) => dateColumnKey(d.entryDate) >= p.startsOn && dateColumnKey(d.entryDate) <= p.endsOn).length]));
  const accounts = await accountSums(client, businessId, year.endsOn);
  const retained = (await loadAccountMap(client, businessId)).get("retained_earnings");
  const retainedAccount = accounts.find((a) => a.id === retained?.accountId) ?? null;
  const { lines, resultMinor } = closingEntry(accounts, retained?.accountId ?? "");
  // Documents of earlier closed years were posted or acknowledged when those years were closed.
  const opening = await openingDateKey(client, businessId);
  const from = [EARLIEST_DAY, opening ?? EARLIEST_DAY, previousEnd ? addDays(previousEnd, 1) : EARLIEST_DAY].sort().at(-1)!;
  const unposted = from > year.endsOn ? [] : await findUnposted(client, businessId, { from, to: year.endsOn });
  const closingLines = lines.filter((l) => l.accountId !== retained?.accountId).length;
  const checks = yearEndChecks({
    year,
    today: businessDateKey(new Date()),
    periods: found.periods,
    previousEnd,
    draftsByPeriod,
    debit: sumBig(accounts.map((a) => a.debit)),
    credit: sumBig(accounts.map((a) => a.credit)),
    unposted: unposted.length,
    retainedEarnings: !retained ? "missing" : retained.isActive ? "ok" : "inactive",
    closingLines,
  });
  return { year, periods: found.periods.map((p) => ({ ...p, drafts: draftsByPeriod.get(p.id) ?? 0 })), accounts, retainedAccount, lines, resultMinor, unposted, unpostedFrom: from, checks };
}

// ---------- Page ----------

export async function yearEndOverview(actor: StaffActor, asked: { startsOn?: string; endsOn?: string }) {
  await assertAccounting(actor, "accounting.view");
  const businessId = actor.businessId;
  const [periods, previousEnd, entries] = await Promise.all([
    loadPeriods(db, businessId),
    latestClosedEnd(db, businessId),
    db.journalEntry.findMany({ where: { businessId, sourceType: YEAR_END_SOURCE, status: "POSTED" }, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], include: { journalLines: { select: { debitMinor: true, creditMinor: true, account: { select: { type: true } } } }, reversedBy: { select: { id: true, number: true } } } }),
  ]);
  const options = yearOptions(periods, previousEnd);
  const today = businessDateKey(new Date());
  const chosen: YearRange | null = asked.startsOn && asked.endsOn && isDateKey(asked.startsOn) && isDateKey(asked.endsOn) ? { startsOn: asked.startsOn, endsOn: asked.endsOn } : suggestedYear(options, today);

  let preview: Awaited<ReturnType<typeof buildPreview>> | null = null;
  let error: string | null = null;
  if (chosen) {
    try {
      preview = await buildPreview(businessId, chosen);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      error = e.message;
    }
  }

  // A closed year whose last period was reopened and posted to again shows what is not closed any more.
  const unclosed = previousEnd ? sumBig((await accountSums(db, businessId, previousEnd)).filter((a) => a.type === "INCOME" || a.type === "EXPENSE").map((a) => a.credit - a.debit)) : 0n;
  return {
    periods: periods.length,
    options,
    chosen,
    preview,
    error,
    unclosed: previousEnd && unclosed !== 0n ? { endsOn: previousEnd, amountMinor: unclosed } : null,
    closed: entries.map((e) => ({
      id: e.id,
      number: e.number,
      startsOn: (e.sourceId ?? "").slice(0, 10),
      endsOn: dateColumnKey(e.entryDate),
      postedAt: e.postedAt,
      reversedBy: e.reversedBy,
      resultMinor: sumBig(e.journalLines.filter((l) => l.account.type === "INCOME" || l.account.type === "EXPENSE").map((l) => l.debitMinor - l.creditMinor)),
    })),
  };
}

async function buildPreview(businessId: string, year: YearRange) {
  const e = await evaluate(db, businessId, year);
  const listed = await describeDocuments(db, businessId, e.unposted.slice(0, LISTED_DOCUMENTS));
  const label = (line: LedgerLine) => {
    const account = e.accounts.find((a) => a.id === line.accountId);
    return { account: account ? `${account.code} ${account.name}` : "Retained earnings (not chosen)", debitMinor: line.debitMinor, creditMinor: line.creditMinor };
  };
  return {
    year: e.year,
    periods: e.periods,
    checks: e.checks,
    ready: e.checks.every((c) => c.state !== "failed"),
    lines: e.lines.map(label),
    resultMinor: e.resultMinor,
    unposted: {
      total: e.unposted.length,
      from: e.unposted[0]?.dateKey ?? e.unpostedFrom,
      digest: listDigest(e.unposted),
      byType: SOURCE_TYPES.map((type) => ({ label: SOURCE_LABEL[type], count: e.unposted.filter((d) => d.type === type).length })).filter((t) => t.count > 0),
      listed: listed.map((d) => ({ key: d.key, dateKey: d.dateKey, typeLabel: SOURCE_LABEL[d.type], label: d.label, blocked: d.blocked })),
    },
  };
}

// ---------- Posting ----------

const closeSchema = z.object({
  startsOn: z.string().trim().refine(isDateKey, "Choose the year"),
  endsOn: z.string().trim().refine(isDateKey, "Choose the year"),
  acknowledge: z.literal("on").optional(),
  unpostedDigest: z.string().max(64).optional().default(""),
});

/** Posts the closing entry on the last day, then closes the open periods of the year, all or nothing. */
export async function closeYear(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.close");
  const input = closeSchema.parse(raw);
  const year = { startsOn: input.startsOn, endsOn: input.endsOn };
  const businessId = actor.businessId;
  try {
    return await db.$transaction(async (tx) => {
      await lockLedgerSetup(tx, businessId);
      // Entries being posted in these periods hold a share lock on them, so from here on nothing can slip in.
      await tx.$queryRaw`SELECT "id" FROM "fiscal_periods" WHERE "businessId" = ${businessId} AND "startsOn" <= ${year.endsOn}::date AND "endsOn" >= ${year.startsOn}::date ORDER BY "startsOn" FOR UPDATE`;
      const before = await tx.journalEntry.findMany({ where: { businessId, sourceType: YEAR_END_SOURCE, OR: [{ sourceId: year.startsOn }, { sourceId: { startsWith: `${year.startsOn}/` } }] }, select: { number: true, reversedBy: { select: { id: true } } } });
      const current = before.find((b) => !b.reversedBy);
      if (current) throw new ConflictError(`This year is already closed with ${current.number}.`);

      const e = await evaluate(tx, businessId, year);
      const failed = e.checks.find((c) => c.state === "failed");
      if (failed) throw new DomainError(`${failed.label}: ${failed.detail}`, "YEAR_NOT_READY");
      if (e.unposted.length && input.acknowledge !== "on") throw new ValidationError("Confirm the documents that stay unposted.", { acknowledge: "Confirm the list first" });
      if (e.unposted.length && input.unpostedDigest !== listDigest(e.unposted)) throw new ConflictError("The list of unposted documents changed. Reload the page and check it again.");

      const entry = await createEntryTx(tx, actor, { dateKey: year.endsOn, memo: `Year-end closing ${year.startsOn} to ${year.endsOn}`, lines: e.lines, source: { type: YEAR_END_SOURCE, id: yearEndSourceId(year.startsOn, before.length) } });
      await postEntryTx(tx, actor, entry.id);
      const toClose = e.periods.filter((p) => p.status === "OPEN");
      for (const period of toClose) await closePeriodTx(tx, actor, period.id);
      await recordAudit(tx, actor, {
        action: "fiscal_year.closed",
        entityType: "JournalEntry",
        entityId: entry.id,
        after: { ...year, entry: entry.number, resultMinor: e.resultMinor, closedPeriods: toClose.map((p) => p.name), acknowledgedUnposted: e.unposted.length, acknowledgedDocuments: e.unposted.slice(0, 1000).map((d) => `${d.type}:${d.id}`) },
      });
      return { id: entry.id, number: entry.number, resultMinor: e.resultMinor, closedPeriods: toClose.length };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This year was just closed by someone else. Reload the page.");
    throw error;
  }
}
