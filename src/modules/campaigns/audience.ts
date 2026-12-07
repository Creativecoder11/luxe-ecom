import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { dhakaDayStart, type CampaignChannel, type Segment } from "./rules";

/** Orders that count as "ordered" (same rule as customer spend and reports). */
const COUNTED = Prisma.sql`o."status" NOT IN ('DRAFT', 'CANCELLED')`;

/** WHERE conditions on customers "c" for a validated segment. Every value is a bound parameter. */
function segmentConditions(businessId: string, s: Segment): Prisma.Sql {
  const where: Prisma.Sql[] = [Prisma.sql`c."businessId" = ${businessId}`];
  const orders = Prisma.sql`FROM "orders" o WHERE o."customerId" = c."id" AND ${COUNTED}`;
  if (s.customerType) where.push(Prisma.sql`c."type" = ${s.customerType}::"CustomerType"`);
  if (s.tags?.length) where.push(Prisma.sql`EXISTS (SELECT 1 FROM "customer_tag_assignments" a JOIN "customer_tags" t ON t."id" = a."tagId" WHERE a."customerId" = c."id" AND t."name" IN (${Prisma.join(s.tags)}))`);
  if (s.districts?.length) {
    const codes = Prisma.join(s.districts);
    where.push(Prisma.sql`(EXISTS (SELECT 1 FROM "customer_addresses" d WHERE d."customerId" = c."id" AND d."district" IN (${codes})) OR EXISTS (SELECT 1 ${orders} AND o."shippingAddress"->>'district' IN (${codes})))`);
  }
  if (s.orderedSince) where.push(Prisma.sql`EXISTS (SELECT 1 ${orders} AND o."placedAt" >= ${dhakaDayStart(s.orderedSince)})`);
  if (s.notOrderedSince) where.push(Prisma.sql`NOT EXISTS (SELECT 1 ${orders} AND o."placedAt" >= ${dhakaDayStart(s.notOrderedSince)})`);
  if (s.minOrders !== undefined) where.push(Prisma.sql`(SELECT count(*) ${orders}) >= ${s.minOrders}`);
  if (s.maxOrders !== undefined) where.push(Prisma.sql`(SELECT count(*) ${orders}) <= ${s.maxOrders}`);
  return Prisma.join(where, " AND ");
}

/** Marketing is opt-in: no consent row means no (consentAllows is applied again per recipient before sending). */
function consented(channel: CampaignChannel): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM "customer_consents" k WHERE k."customerId" = c."id" AND k."channel" = ${channel}::"ConsentChannel" AND k."purpose" = 'MARKETING' AND k."granted")`;
}

function reachable(channel: CampaignChannel): Prisma.Sql {
  return channel === "SMS" ? Prisma.sql`c."phoneE164" ~ '^\\+8801[3-9][0-9]{8}$'` : Prisma.sql`c."email" IS NOT NULL AND c."email" <> ''`;
}

export interface AudienceCounts {
  /** Customers who match the segment. */
  matched: number;
  /** Of those, with marketing consent for the channel and a usable contact: they would be messaged. */
  ready: number;
  skippedNoConsent: number;
  skippedNoContact: number;
}

export async function countAudience(businessId: string, segment: Segment, channel: CampaignChannel): Promise<AudienceCounts> {
  const [row] = await db.$queryRaw<{ matched: number; consented: number; ready: number }[]>`
    SELECT count(*)::int AS "matched",
           (count(*) FILTER (WHERE ${consented(channel)}))::int AS "consented",
           (count(*) FILTER (WHERE ${consented(channel)} AND ${reachable(channel)}))::int AS "ready"
    FROM "customers" c WHERE ${segmentConditions(businessId, segment)}`;
  const r = row ?? { matched: 0, consented: 0, ready: 0 };
  return { matched: r.matched, ready: r.ready, skippedNoConsent: r.matched - r.consented, skippedNoContact: r.consented - r.ready };
}

/** The next consented customers who have no message of this campaign yet (customers added later are left out). */
export async function nextRecipients(businessId: string, campaign: { id: string; channel: CampaignChannel; startedAt: Date }, segment: Segment, limit: number): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT c."id" FROM "customers" c
    WHERE ${segmentConditions(businessId, segment)}
      AND c."createdAt" <= ${campaign.startedAt}
      AND ${consented(campaign.channel)}
      AND NOT EXISTS (SELECT 1 FROM "message_dispatches" m WHERE m."dedupKey" = 'campaign:' || ${campaign.id}::text || ':' || c."id" || ':' || ${campaign.channel}::text)
    ORDER BY c."id" LIMIT ${limit}`;
  return rows.map((r) => r.id);
}
