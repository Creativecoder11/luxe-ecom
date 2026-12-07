"use client";

import { Minus, Plus, ScanBarcode, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useReducer, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/action-result";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState, Spinner } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { priceOrder } from "@/modules/checkout/pricing";
import { cannotSellReason, changeDue, MAX_POS_LINES, type CartLine, type PosItem } from "@/modules/pos/rules";
import type { PosSaleResult } from "@/modules/pos/sale.service";
import { completeSaleAction, searchPosItemsAction } from "./actions";

const SCAN_ID = "pos-scan";

/** One random key per sale, made in the browser when the first item is added. */
function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

interface Sale {
  lines: CartLine[];
  key: string;
  message: string | null;
}

type Change = { type: "add"; item: PosItem; key: string } | { type: "quantity"; variantId: string; quantity: number } | { type: "message"; text: string | null } | { type: "clear" };

const EMPTY_SALE: Sale = { lines: [], key: "", message: null };

/** A reducer, so scans that answer out of order still all land in the cart. */
function saleReducer(sale: Sale, change: Change): Sale {
  if (change.type === "clear") return EMPTY_SALE;
  if (change.type === "message") return { ...sale, message: change.text };
  if (change.type === "add") {
    const line = sale.lines.find((l) => l.item.variantId === change.item.variantId);
    const quantity = (line?.quantity ?? 0) + 1;
    const problem = cannotSellReason(change.item, quantity) ?? (!line && sale.lines.length >= MAX_POS_LINES ? `At most ${MAX_POS_LINES} different items in one sale.` : null);
    if (problem) return { ...sale, message: problem };
    // The item just looked up replaces the old one, so its price and stock are current.
    const added = { item: change.item, quantity };
    return { key: sale.key || change.key, message: null, lines: line ? sale.lines.map((l) => (l === line ? added : l)) : [...sale.lines, added] };
  }
  if (change.quantity < 1) return { ...sale, message: null, lines: sale.lines.filter((l) => l.item.variantId !== change.variantId) };
  const line = sale.lines.find((l) => l.item.variantId === change.variantId);
  const problem = line ? cannotSellReason(line.item, change.quantity) : null;
  if (problem) return { ...sale, message: problem };
  return { ...sale, message: null, lines: sale.lines.map((l) => (l === line ? { ...l, quantity: change.quantity } : l)) };
}

export function SellScreen({ pricesIncludeTax }: { pricesIncludeTax: boolean }) {
  const [sale, change] = useReducer(saleReducer, EMPTY_SALE);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PosItem[] | null>(null);
  const [tendered, setTendered] = useState("");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [searching, startSearch] = useTransition();

  const [state, formAction] = useActionState(async (prev: ActionResult<PosSaleResult> | null, form: FormData) => {
    const result = await completeSaleAction(prev, form);
    if (result.ok) {
      change({ type: "clear" });
      setTendered("");
      setPhone("");
      setName("");
      setResults(null);
    }
    return result;
  }, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const sold = state?.ok && sale.lines.length === 0 ? state.data : undefined;

  const pricing = sale.lines.length
    ? priceOrder({
        lines: sale.lines.map((l) => ({ key: l.item.variantId, unitPriceMinor: l.item.unitPriceMinor, quantity: l.quantity, taxRateBasisPoints: l.item.taxRateBasisPoints, weightGrams: null })),
        pricesIncludeTax,
        coupon: null,
        zone: null,
        paymentMethod: null,
      })
    : null;
  const total = pricing?.totalMinor ?? 0;
  const tenderedMinor = parseMajorToMinor(tendered);
  const due = pricing && tenderedMinor !== null ? changeDue(total, tenderedMinor) : null;
  const payload = JSON.stringify({ items: sale.lines.map((l) => ({ variantId: l.item.variantId, quantity: l.quantity })), phone, name, tendered, expectedTotalMinor: total, idempotencyKey: sale.key });

  function add(item: PosItem) {
    change({ type: "add", item, key: newKey() });
    setResults(null);
    document.getElementById(SCAN_ID)?.focus();
  }

  function lookUp() {
    const q = query.trim();
    if (!q) return;
    // Cleared at once, so the next scan starts in an empty box.
    setQuery("");
    startSearch(async () => {
      const result = await searchPosItemsAction(q);
      if (!result.ok) {
        change({ type: "message", text: result.error });
        return;
      }
      const { exact, items } = result.data!;
      if (exact) {
        add(exact);
        return;
      }
      setResults(items);
      change({ type: "message", text: items.length ? null : `Nothing found for “${q}”.` });
    });
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[1fr_24rem]">
      <div className="min-w-0 space-y-4">
        <Card className="p-5">
          <form
            role="search"
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              lookUp();
            }}
          >
            <Field id={SCAN_ID} label="Scan or search" className="min-w-0 flex-1">
              {(aria) => <Input {...aria} autoFocus autoComplete="off" placeholder="Barcode, SKU or name" value={query} onChange={(e) => setQuery(e.target.value)} />}
            </Field>
            <Button type="submit" variant="outline">{searching ? <Spinner label="Searching" /> : <ScanBarcode />} Find</Button>
          </form>
          <div aria-live="polite">{sale.message ? <Alert tone="warning" className="mt-3">{sale.message}</Alert> : null}</div>
          {results?.length ? (
            <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
              {results.map((item) => (
                <li key={item.variantId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{item.label}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-mono">{item.sku}</span> · {formatMoney(item.unitPriceMinor)} · {item.available === null ? "stock not counted" : `${item.available} in stock`}</p>
                  </div>
                  {cannotSellReason(item, 1) ? <Badge tone="warning">{item.isBundle ? "Bundle" : "Out of stock"}</Badge> : <Button size="sm" variant="outline" onClick={() => add(item)}>Add</Button>}
                </li>
              ))}
            </ul>
          ) : null}
        </Card>
        <Card>
          {sale.lines.length === 0 ? (
            <EmptyState title="No items yet" className="border-0" description="Scan a barcode to start a sale." />
          ) : (
            <ul className="divide-y divide-border">
              {sale.lines.map(({ item, quantity }) => (
                <li key={item.variantId} className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 sm:grid-cols-[1fr_auto_7rem_auto]">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.label}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-mono">{item.sku}</span> · {formatMoney(item.unitPriceMinor)} each</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="icon" variant="outline" aria-label={`Remove one ${item.label}`} onClick={() => change({ type: "quantity", variantId: item.variantId, quantity: quantity - 1 })}><Minus /></Button>
                    <span className="w-10 text-center text-sm font-medium tabular-nums">{quantity}</span>
                    <Button size="icon" variant="outline" aria-label={`Add one ${item.label}`} onClick={() => change({ type: "quantity", variantId: item.variantId, quantity: quantity + 1 })}><Plus /></Button>
                  </div>
                  <p className="text-right text-sm font-medium tabular-nums">{formatMoney(item.unitPriceMinor * quantity)}</p>
                  <Button size="icon" variant="ghost" aria-label={`Remove ${item.label}`} onClick={() => change({ type: "quantity", variantId: item.variantId, quantity: 0 })}><X /></Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="space-y-4">
        {sold ? (
          <Card className="space-y-3 p-5" role="status">
            <Badge tone="success">Sale complete</Badge>
            <p className="font-mono text-sm">{sold.number}</p>
            <div>
              <p className="text-sm text-muted-foreground">Change to give</p>
              <p className="text-3xl font-bold tabular-nums">{formatMoney(sold.changeMinor)}</p>
            </div>
            <Link href={`/admin/pos/receipt/${sold.orderId}`} className={buttonVariants({ variant: "outline" })}>Open receipt</Link>
          </Card>
        ) : null}
        <Card className="p-5">
          <form action={formAction} className="space-y-4" noValidate>
            <input type="hidden" name="payload" value={payload} />
            {state && !state.ok ? <FormAlert state={state} /> : null}
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-muted-foreground">Subtotal</dt><dd className="tabular-nums">{formatMoney(pricing?.subtotalMinor ?? 0)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted-foreground">VAT{pricesIncludeTax ? " (included)" : ""}</dt><dd className="tabular-nums">{formatMoney(pricing?.taxMinor ?? 0)}</dd></div>
              <div className="flex items-baseline justify-between border-t border-border pt-2"><dt className="font-semibold">Total</dt><dd className="text-2xl font-bold tabular-nums">{formatMoney(total)}</dd></div>
            </dl>
            <Field id="pos-tendered" label="Cash received (৳)" error={errors.tendered} required>
              {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" value={tendered} onChange={(e) => setTendered(e.target.value)} />}
            </Field>
            <p className="flex justify-between text-sm" aria-live="polite"><span className="text-muted-foreground">Change</span><span className="font-semibold tabular-nums">{due === null ? "—" : formatMoney(due)}</span></p>
            <Field id="pos-phone" label="Customer mobile" error={errors.phone} hint="Leave empty for a walk-in customer.">
              {(aria) => <Input {...aria} inputMode="tel" autoComplete="off" placeholder="01712345678" value={phone} onChange={(e) => setPhone(e.target.value)} />}
            </Field>
            {phone.trim() ? (
              <Field id="pos-name" label="Customer name" error={errors.name} hint="Needed when the number is new.">
                {(aria) => <Input {...aria} autoComplete="off" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
              </Field>
            ) : null}
            <SubmitButton size="lg" className="w-full" disabled={sale.lines.length === 0} pendingLabel="Saving sale…">Complete cash sale</SubmitButton>
          </form>
        </Card>
      </div>
    </div>
  );
}
