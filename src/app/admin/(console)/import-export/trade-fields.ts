import type { RecordField } from "@/components/admin/record-form";
import { dateToDay } from "@/lib/calendar-day";
import { minorDigits } from "@/lib/money";
import { TRADE_CURRENCIES } from "@/modules/trade/rules";

/** Minor units as an editable amount in their own currency. */
export function amountInput(minor: number, currency: string): string {
  return (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));
}

const currencyOptions = TRADE_CURRENCIES.map((c) => ({ value: c, label: c }));

interface ShipmentValues {
  id: string;
  direction: string;
  supplierId: string | null;
  supplier: { name: string } | null;
  purchaseOrder: { id: string; number: string } | null;
  counterparty: string | null;
  expectedOn: Date | null;
  currency: string;
  goodsValueMinor: number;
  fxRate: string | null;
  note: string | null;
}

export function shipmentFields(options: { shipment?: ShipmentValues; suppliers: { id: string; name: string }[]; orders: { id: string; label: string }[] }): RecordField[] {
  const s = options.shipment;
  const suppliers = options.suppliers.map((x) => ({ value: x.id, label: x.name }));
  if (s?.supplierId && s.supplier && !suppliers.some((x) => x.value === s.supplierId)) suppliers.push({ value: s.supplierId, label: s.supplier.name });
  const orders = options.orders.map((x) => ({ value: x.id, label: x.label }));
  if (s?.purchaseOrder && !orders.some((x) => x.value === s.purchaseOrder!.id)) orders.push({ value: s.purchaseOrder.id, label: s.purchaseOrder.number });
  const trade = !s || s.direction === "IMPORT";
  return [
    ...(s
      ? [{ kind: "hidden" as const, name: "shipmentId", value: s.id }, { kind: "hidden" as const, name: "direction", value: s.direction }]
      : [{ kind: "select" as const, name: "direction", label: "Direction", required: true, options: [{ value: "IMPORT", label: "Import" }, { value: "EXPORT", label: "Export" }], defaultValue: "IMPORT" }]),
    ...(trade
      ? [
          { kind: "select" as const, name: "supplierId", label: "Supplier (imports)", defaultValue: s?.supplierId ?? "", options: [{ value: "", label: "No supplier" }, ...suppliers] },
          { kind: "select" as const, name: "purchaseOrderId", label: "Purchase order (imports)", hint: "Needed for landed cost.", defaultValue: s?.purchaseOrder?.id ?? "", options: [{ value: "", label: "No purchase order" }, ...orders] },
        ]
      : []),
    { kind: "text", name: "counterparty", label: "Counterparty", hint: "The buyer, or the seller when it is not a supplier here.", defaultValue: s?.counterparty ?? "", maxLength: 160 },
    { kind: "date", name: "expectedOn", label: "Expected on", defaultValue: s?.expectedOn ? dateToDay(s.expectedOn) : "" },
    { kind: "select", name: "currency", label: "Currency", required: true, defaultValue: s?.currency ?? "USD", options: currencyOptions },
    { kind: "text", name: "goodsValue", label: "Goods value", inputMode: "decimal", hint: "In the currency above.", defaultValue: s ? amountInput(s.goodsValueMinor, s.currency) : "" },
    { kind: "text", name: "fxRate", label: "Exchange rate", inputMode: "decimal", hint: "BDT per 1 unit of the currency. Blank for BDT.", defaultValue: s?.fxRate ?? "" },
    { kind: "textarea", name: "note", label: "Note", defaultValue: s?.note ?? "", maxLength: 1000, wide: true },
  ];
}

interface LcValues {
  id: string;
  lcNumber: string;
  bankName: string;
  currency: string;
  amountMinor: number;
  issuedOn: Date | null;
  expiresOn: Date | null;
  shipmentId: string | null;
  shipment: { id: string; number: string } | null;
  note: string | null;
}

export function lcFields(options: { lc?: LcValues; currency?: string; shipments: { id: string; number: string }[]; shipmentId?: string }): RecordField[] {
  const lc = options.lc;
  const shipmentId = lc?.shipmentId ?? options.shipmentId ?? "";
  const linked = lc?.shipment;
  const shipments = options.shipments.length && linked && !options.shipments.some((s) => s.id === linked.id) ? [...options.shipments, linked] : options.shipments;
  return [
    ...(lc ? [{ kind: "hidden" as const, name: "lcId", value: lc.id }] : []),
    { kind: "text", name: "lcNumber", label: "LC number", required: true, defaultValue: lc?.lcNumber, maxLength: 80 },
    { kind: "text", name: "bankName", label: "Bank", required: true, defaultValue: lc?.bankName, maxLength: 120 },
    { kind: "select", name: "currency", label: "Currency", required: true, defaultValue: lc?.currency ?? options.currency ?? "USD", options: currencyOptions },
    { kind: "text", name: "amount", label: "Amount", inputMode: "decimal", required: true, defaultValue: lc ? amountInput(lc.amountMinor, lc.currency) : "" },
    { kind: "date", name: "issuedOn", label: "Issued on", defaultValue: lc?.issuedOn ? dateToDay(lc.issuedOn) : "" },
    { kind: "date", name: "expiresOn", label: "Expires on", defaultValue: lc?.expiresOn ? dateToDay(lc.expiresOn) : "" },
    shipments.length
      ? { kind: "select", name: "shipmentId", label: "Shipment", defaultValue: shipmentId, options: [{ value: "", label: "Not linked" }, ...shipments.map((s) => ({ value: s.id, label: s.number }))] }
      : { kind: "hidden", name: "shipmentId", value: shipmentId },
    { kind: "text", name: "note", label: "Note", defaultValue: lc?.note ?? "", maxLength: 500 },
  ];
}
