import { ArrowRight, Award, Boxes, LayoutGrid, PackageX, Truck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BarChart } from "@/components/admin/charts/bar-chart";
import { NEUTRAL_COLOR, SERIES_COLORS } from "@/components/admin/charts/palette";
import { DonutChart } from "@/components/admin/charts/donut-chart";
import { LineChart } from "@/components/admin/charts/line-chart";
import { Sparkline } from "@/components/admin/charts/sparkline";
import { DeltaChip, KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card } from "@/components/ui/display";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils/cn";
import { can, type StaffActor } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import {
  getCatalogCounts,
  getCustomerSummary,
  getMonthlyTrends,
  getOrdersByChannel,
  getOrderStatusSummary,
  getSalesSummary,
  getTopCategories,
  getTopProducts,
  getYearlyTotals,
} from "@/modules/reports/dashboard";
import { MONTH_LABELS, parseRange, RANGE_LABEL, type RangeKey } from "@/modules/reports/definitions";
import { RangeTabs } from "./range-tabs";

export const metadata: Metadata = { title: "Dashboard" };

type Params = Record<string, string | string[] | undefined>;
const money = (minor: number) => formatMoney(minor, "BDT");
const count = (n: number) => new Intl.NumberFormat("en-IN").format(n);

/** States which period a widget covers; the range itself is chosen once, in the page header. */
function PeriodBadge({ range }: { range: RangeKey }) {
  return <Badge>{RANGE_LABEL[range]}</Badge>;
}

type AttentionTone = "warning" | "danger";

function AttentionItem({ href, label, value, tone }: { href: string; label: string; value: number; tone: AttentionTone }) {
  const active = value > 0;
  return (
    <Link
      href={href}
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm transition-colors",
        !active && "border-border bg-surface text-muted-foreground hover:border-border-strong",
        active && tone === "warning" && "border-warning/25 bg-warning-soft text-warning hover:border-warning/50",
        active && tone === "danger" && "border-danger/25 bg-danger-soft text-danger hover:border-danger/50",
      )}
    >
      <span className="font-medium">{label}</span>
      <span className="flex items-center gap-1.5 font-display text-lg font-bold tabular-nums">
        {count(value)}
        <ArrowRight className="size-4" aria-hidden="true" />
      </span>
    </Link>
  );
}

function NeedsAttention({ awaiting, outOfStock, lowStock }: { awaiting: number; outOfStock: number; lowStock: number }) {
  return (
    <section aria-labelledby="attention-heading" className="mb-6">
      <h2 id="attention-heading" className="mb-2 font-sans text-sm font-medium tracking-normal text-muted-foreground">
        Needs attention
      </h2>
      {awaiting + outOfStock + lowStock === 0 ? (
        <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-muted-foreground">Nothing needs attention right now.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <AttentionItem href="/admin/orders?status=PENDING_CONFIRMATION" label="Awaiting confirmation" value={awaiting} tone="warning" />
          <AttentionItem href="/admin/inventory?filter=out" label="Out of stock" value={outOfStock} tone="danger" />
          <AttentionItem href="/admin/inventory?filter=low" label="Low stock" value={lowStock} tone="warning" />
        </div>
      )}
    </section>
  );
}

function DashCard({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0 p-5", className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <h2 className="font-sans text-sm font-medium tracking-normal text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

function NotTracked({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function Initials({ name, title }: { name: string; title?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
  return (
    <span title={title ?? name} className="-ml-2 flex size-8 items-center justify-center rounded-full border-2 border-surface bg-[#d1e3fd] text-[0.6875rem] font-bold text-[#0b4fb3] first:ml-0">
      {initials || "?"}
    </span>
  );
}

function StatBadge({ label, value, tone }: { label: string; value: number; tone: "blue" | "green" | "red" }) {
  return (
    <p className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
      {label}
      <span className={cn("min-w-7 rounded-full px-1.5 py-0.5 text-center text-[0.6875rem] font-bold text-white", tone === "blue" ? "bg-[#1570ef]" : tone === "green" ? "bg-[#12b76a]" : "bg-[#f04438]")}>
        {String(value).padStart(2, "0")}
      </span>
    </p>
  );
}

function CountCard({ icon, title, value, rows, href }: { icon: ReactNode; title: string; value: number; rows: ReactNode; href: string }) {
  return (
    <section className="flex min-w-0 items-center gap-4 rounded-2xl border border-border bg-surface p-5 shadow-card" aria-label={title}>
      <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[#1570ef] text-white">{icon}</span>
      <div className="min-w-0 flex-1">
        <h2 className="font-sans text-sm font-medium tracking-normal">
          <Link href={href} className="hover:underline">
            {title}
          </Link>
        </h2>
        <p className="font-display text-2xl font-bold">{String(value).padStart(2, "0")}</p>
      </div>
      <div className="space-y-1.5">{rows}</div>
    </section>
  );
}

async function Dashboard({ searchParams }: { searchParams: Promise<Params> }) {
  const actor: StaffActor = await requireStaff();
  if (!can(actor, "reports.view")) {
    return (
      <>
        <AdminPageHeader title={`Welcome, ${actor.name}`} description={`Signed in as ${actor.roleName}.`} />
        <p className="text-sm text-muted-foreground">Use the navigation to open the modules your role can access.</p>
      </>
    );
  }
  const params = await searchParams;
  // One range for every widget (header control). Charts with a fixed period say so in their title.
  const range = parseRange(params.range, "month");
  const [sales, customers, trends, years, channels, status, allTimeStatus, catalog, topCategories, topProducts] = await Promise.all([
    getSalesSummary(actor, range),
    getCustomerSummary(actor, range),
    getMonthlyTrends(actor),
    getYearlyTotals(actor),
    getOrdersByChannel(actor, range),
    getOrderStatusSummary(actor, range),
    // "Needs attention" counts every pending order, however old, not just this period's.
    range === "all" ? null : getOrderStatusSummary(actor, "all"),
    getCatalogCounts(actor),
    getTopCategories(actor, range),
    getTopProducts(actor, range),
  ]);
  const awaiting = (allTimeStatus ?? status).awaiting;
  const monthLabels = trends.map((t) => MONTH_LABELS[t.month]!);
  const yearRevenue = trends.reduce((s, t) => s + t.websiteMinor + t.otherMinor, 0);
  const channelTotal = channels.reduce((s, c) => s + c.orders, 0);
  const canSeeFinance = can(actor, "finance.view");

  return (
    <>
      <AdminPageHeader
        title="Dashboard"
        description="Computed from your orders, customers, catalog and stock. Sales exclude drafts and cancelled orders; times are Bangladesh time."
        actions={<RangeTabs value={range} />}
      />

      <NeedsAttention awaiting={awaiting} outOfStock={catalog.stock.outOfStock} lowStock={catalog.stock.lowStock} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Gross sales"
          value={money(sales.revenue.value)}
          delta={sales.revenue.delta}
          sparkline={<Sparkline values={trends.map((t) => t.websiteMinor + t.otherMinor)} label="Gross sales by month this year" />}
          definition={`${RANGE_LABEL[range]} · excludes drafts and cancelled orders`}
        />
        <KpiCard label="Orders" value={count(sales.orders.value)} delta={sales.orders.delta} definition={`${RANGE_LABEL[range]} · all channels`} />
        <KpiCard label="Average order value" value={money(sales.aov.value)} delta={sales.aov.delta} definition={`${RANGE_LABEL[range]} · gross sales ÷ orders`} />
        <KpiCard
          label="Customers"
          value={count(customers.total)}
          sparkline={<Sparkline values={trends.map((t) => t.newCustomers)} label="New customers by month this year" />}
          definition="All customer accounts · bars: new customers per month this year"
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <DashCard title="Estimated gross profit" action={<PeriodBadge range={range} />}>
          <p className="font-display text-2xl font-bold tabular-nums">{money(sales.grossProfit.value)}</p>
          <div className="mt-2">
            <DeltaChip delta={sales.grossProfit.delta} />
          </div>
          {sales.grossProfit.uncostedLines > 0 ? (
            <p className="mt-3 text-xs text-warning">
              {count(sales.grossProfit.uncostedLines)} order line{sales.grossProfit.uncostedLines === 1 ? "" : "s"} without a cost price excluded.
            </p>
          ) : null}
          {canSeeFinance ? (
            <Link href="/admin/finance" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-primary underline-offset-4 hover:underline">
              View financial report <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </DashCard>

        <DashCard title="Customer insights" action={<PeriodBadge range={range} />}>
          <h3 className="text-sm text-muted-foreground">Top customers</h3>
          {customers.top.length ? (
            <div className="mt-1.5 flex">
              {customers.top.map((c) => (
                <Initials key={c.id} name={c.name} title={`${c.name}: ${money(c.spentMinor)} across ${c.orders} order${c.orders === 1 ? "" : "s"}`} />
              ))}
            </div>
          ) : (
            <NotTracked>No orders in this period.</NotTracked>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-4">
            <div>
              <dt className="text-sm text-muted-foreground">Cart abandonment</dt>
              <dd className="font-display text-xl font-bold tabular-nums">{customers.cartAbandonmentPercent === null ? "—" : `${customers.cartAbandonmentPercent}%`}</dd>
              <dd className="text-xs text-subtle-foreground">Carts idle 1h+ vs website orders</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Repeat purchase</dt>
              <dd className="font-display text-xl font-bold tabular-nums">{customers.repeatPurchasePercent === null ? "—" : `${customers.repeatPurchasePercent}%`}</dd>
              <dd className="text-xs text-subtle-foreground">All time</dd>
            </div>
          </dl>
        </DashCard>

        <DashCard title="Average revenue per customer · this year" className="md:col-span-2 xl:col-span-1">
          <LineChart
            title="Average revenue per customer by month"
            labels={monthLabels}
            format="money"
            series={[{ key: "arpc", label: "Revenue per customer", color: SERIES_COLORS[0], values: trends.map((t) => t.revenuePerCustomerMinor) }]}
          />
        </DashCard>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <DashCard title="Orders by channel" action={<PeriodBadge range={range} />}>
          <p className="-mt-2 mb-2 font-display text-2xl font-bold">
            {count(channelTotal)}
          </p>
          <BarChart title="Orders by channel" labels={channels.map((c) => c.label)} format="count" series={[{ key: "orders", label: "Orders", color: SERIES_COLORS[0], values: channels.map((c) => c.orders) }]} />
        </DashCard>
        <DashCard title="New customers · this year">
          <p className="-mt-2 mb-2 font-display text-2xl font-bold">{count(trends.reduce((s, t) => s + t.newCustomers, 0))}</p>
          <LineChart title="New customers by month (first order)" labels={monthLabels} format="count" series={[{ key: "new", label: "New customers", color: SERIES_COLORS[0], values: trends.map((t) => t.newCustomers) }]} />
        </DashCard>
        <DashCard title="Revenue vs gross profit · by year">
          {years.length ? (
            <BarChart
              title="Revenue and estimated gross profit by year"
              labels={years.map((y) => y.year)}
              format="money"
              series={[
                { key: "profit", label: "Gross profit", color: SERIES_COLORS[1], values: years.map((y) => y.grossProfitMinor) },
                { key: "revenue", label: "Revenue", color: SERIES_COLORS[0], values: years.map((y) => y.revenueMinor) },
              ]}
            />
          ) : (
            <NotTracked>No sales recorded yet.</NotTracked>
          )}
        </DashCard>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <DashCard title="Order status" action={<PeriodBadge range={range} />}>
          <DonutChart
            title="Orders by status"
            centerLabel="Total orders"
            segments={[
              { label: "In progress", value: status.open, color: SERIES_COLORS[0] },
              { label: "Delivered", value: status.delivered, color: SERIES_COLORS[1] },
              { label: "Cancelled / returned / failed", value: status.closed, color: NEUTRAL_COLOR },
            ]}
          />
          {status.awaiting > 0 ? (
            <Link href="/admin/orders?status=PENDING_CONFIRMATION" className="mt-3 block text-center text-xs font-semibold text-[#1570ef] hover:underline">
              {status.awaiting} awaiting confirmation →
            </Link>
          ) : null}
        </DashCard>
        <DashCard title="Sales overview · this year" className="lg:col-span-2">
          <p className="-mt-2 mb-1 font-display text-2xl font-bold">{money(yearRevenue)}</p>
          <LineChart
            title="Monthly sales by channel"
            labels={monthLabels}
            format="money"
            height={250}
            series={[
              { key: "website", label: "Website sales", color: SERIES_COLORS[0], values: trends.map((t) => t.websiteMinor) },
              { key: "other", label: "Facebook, phone & other sales", color: SERIES_COLORS[1], values: trends.map((t) => t.otherMinor) },
            ]}
          />
        </DashCard>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <DashCard title="Suppliers" className="lg:row-span-2">
          <div className="flex items-center gap-4">
            <span className="flex size-12 items-center justify-center rounded-full bg-[#1570ef] text-white">
              <Truck className="size-5" aria-hidden="true" />
            </span>
            <p className="font-display text-2xl font-bold">{String(catalog.suppliers.total).padStart(2, "0")}</p>
            <div className="ml-auto space-y-1.5">
              <StatBadge label="Active" value={catalog.suppliers.active} tone="green" />
              <StatBadge label="Inactive" value={catalog.suppliers.inactive} tone="red" />
            </div>
          </div>
          <h3 className="mt-5 text-xs text-muted-foreground">Top suppliers (by purchase orders)</h3>
          {catalog.suppliers.top.length ? (
            <div className="mt-1.5 flex">
              {catalog.suppliers.top.map((s) => (
                <Initials key={s.id} name={s.name} title={`${s.name}: ${s.purchaseOrders} purchase order${s.purchaseOrders === 1 ? "" : "s"}`} />
              ))}
            </div>
          ) : (
            <NotTracked>No purchase orders yet.</NotTracked>
          )}
          <div className="mt-6 grid grid-cols-2 gap-3">
            <Link href="/admin/purchasing/suppliers" className="rounded-full bg-[#1570ef] py-2.5 text-center text-sm font-semibold text-white hover:bg-[#175cd3]">
              All suppliers
            </Link>
            <Link href="/admin/purchasing" className="rounded-full bg-[#b2d1fb] py-2.5 text-center text-sm font-semibold text-[#0b4fb3] hover:bg-[#9cc4fa]">
              Purchase orders
            </Link>
          </div>
        </DashCard>
        <CountCard
          icon={<Boxes className="size-5" aria-hidden="true" />}
          title="Total products"
          value={catalog.products.total}
          href="/admin/catalog/products"
          rows={
            <>
              <StatBadge label="Published" value={catalog.products.active} tone="blue" />
              <StatBadge label="Draft" value={catalog.products.draft} tone="green" />
            </>
          }
        />
        <CountCard
          icon={<Award className="size-5" aria-hidden="true" />}
          title="Total brands"
          value={catalog.brands.total}
          href="/admin/catalog/brands"
          rows={
            <>
              <StatBadge label="Active" value={catalog.brands.active} tone="blue" />
              <StatBadge label="Hidden" value={catalog.brands.hidden} tone="green" />
            </>
          }
        />
        <CountCard
          icon={<LayoutGrid className="size-5" aria-hidden="true" />}
          title="Total categories"
          value={catalog.categories.total}
          href="/admin/catalog/categories"
          rows={
            <>
              <StatBadge label="Top level" value={catalog.categories.topLevel} tone="blue" />
              <StatBadge label="Sub-categories" value={catalog.categories.sub} tone="green" />
            </>
          }
        />
        <CountCard
          icon={<PackageX className="size-5" aria-hidden="true" />}
          title="Out of stock"
          value={catalog.stock.outOfStock}
          href="/admin/inventory?filter=out"
          rows={
            <>
              <StatBadge label="Out of stock" value={catalog.stock.outOfStock} tone="red" />
              <StatBadge label="Low stock" value={catalog.stock.lowStock} tone="green" />
            </>
          }
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <DashCard title="Top performing categories" action={<PeriodBadge range={range} />}>
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                <th scope="col" className="py-2 font-medium">#</th>
                <th scope="col" className="py-2 font-medium">Category</th>
                <th scope="col" className="py-2 text-right font-medium">Units sold</th>
                <th scope="col" className="py-2 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {topCategories.length ? (
                topCategories.map((c, i) => (
                  <tr key={c.name} className="border-b border-border/60">
                    <td className="py-3">{i + 1}.</td>
                    <td className="py-3">{c.name}</td>
                    <td className="py-3 text-right tabular-nums">{count(c.units)}</td>
                    <td className="py-3 text-right tabular-nums">{money(c.revenueMinor)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="py-6 text-center text-muted-foreground">
                    No sales in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </DashCard>
        <DashCard title="Top selling products" className="lg:col-span-2" action={<PeriodBadge range={range} />}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-xs">
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th scope="col" className="py-2 font-medium">#</th>
                  <th scope="col" className="py-2 font-medium">Image</th>
                  <th scope="col" className="py-2 font-medium">Product</th>
                  <th scope="col" className="py-2 text-right font-medium">Units sold</th>
                  <th scope="col" className="py-2 text-right font-medium">Rating</th>
                  <th scope="col" className="py-2 text-right font-medium">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {topProducts.length ? (
                  topProducts.map((p, i) => (
                    <tr key={p.productId ?? p.title} className="border-b border-border/60">
                      <td className="py-2.5">{i + 1}.</td>
                      <td className="py-2.5">
                        <span className="flex size-11 items-center justify-center overflow-hidden rounded-lg bg-surface-muted">
                          {p.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.imageUrl} alt="" className="size-full object-cover" />
                          ) : (
                            <Boxes className="size-4 text-subtle-foreground" aria-hidden="true" />
                          )}
                        </span>
                      </td>
                      <td className="py-2.5">
                        {p.productId ? (
                          <Link href={`/admin/catalog/products/${p.productId}`} className="hover:underline">
                            {p.title}
                          </Link>
                        ) : (
                          p.title
                        )}
                      </td>
                      <td className="py-2.5 text-right tabular-nums">{count(p.units)}</td>
                      <td className="py-2.5 text-right text-muted-foreground" title="Product reviews are not built yet">
                        —
                      </td>
                      <td className="py-2.5 text-right tabular-nums">{money(p.revenueMinor)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-muted-foreground">
                      No sales in this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </DashCard>
      </div>
    </>
  );
}

export default function AdminDashboardPage({ searchParams }: PageProps<"/admin">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}
