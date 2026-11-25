import { describe, expect, it } from "vitest";
import { buildInvoiceSnapshot, invoiceTotalsProblems, readInvoiceSnapshot, type SnapshotOrder } from "@/modules/invoices/snapshot";

const order: SnapshotOrder = {
  number: "ORD-261125-0001",
  placedAt: new Date("2026-11-25T05:00:00Z"),
  currency: "BDT",
  contactName: "Rahim",
  contactPhoneE164: "+8801712345678",
  contactEmail: null,
  shippingAddress: { addressLine: "House 1, Road 2", area: null, upazila: "Mirpur", districtName: "Dhaka" },
  subtotalMinor: 110000,
  discountMinor: 10000,
  shippingMinor: 6000,
  codFeeMinor: 1000,
  taxMinor: 13043,
  pricesIncludeTax: true,
  totalMinor: 107000,
  paymentMethod: "COD",
  items: [
    { productTitle: "Mug", variantTitle: "Blue", sku: "MUG-B", quantity: 2, unitPriceMinor: 55000, discountMinor: 10000, taxRateBasisPoints: 1500, taxMinor: 13043, lineTotalMinor: 100000 },
  ],
};
const seller = { storeName: "Luxe", vatRegistrationNumber: "000123456-0101", supportPhone: null, supportEmail: "help@luxe.test" };

describe("invoice snapshot", () => {
  it("copies the order snapshot and seller identity", () => {
    const s = buildInvoiceSnapshot(order, seller);
    expect(s.orderNumber).toBe("ORD-261125-0001");
    expect(s.seller).toEqual({ name: "Luxe", vatRegistrationNumber: "000123456-0101", phone: null, email: "help@luxe.test" });
    expect(s.buyer.address).toBe("House 1, Road 2, Mirpur, Dhaka");
    expect(s.lines[0]!.description).toBe("Mug (Blue)");
    expect(s.totalMinor).toBe(order.totalMinor);
  });

  it("adds up exactly like the order (MVP 8)", () => {
    expect(invoiceTotalsProblems(buildInvoiceSnapshot(order, seller))).toEqual([]);
    const exclusive = buildInvoiceSnapshot({ ...order, pricesIncludeTax: false, totalMinor: 107000 + 13043 }, seller);
    expect(invoiceTotalsProblems(exclusive)).toEqual([]);
  });

  it("reports a snapshot that does not add up", () => {
    const broken = { ...buildInvoiceSnapshot(order, seller), totalMinor: 1 };
    expect(invoiceTotalsProblems(broken)).toHaveLength(1);
  });

  it("round-trips through JSON storage and rejects unknown shapes", () => {
    const s = buildInvoiceSnapshot(order, seller);
    expect(readInvoiceSnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(readInvoiceSnapshot({ version: 99 })).toBeNull();
    expect(readInvoiceSnapshot(null)).toBeNull();
  });
});
