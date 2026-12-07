/**
 * Catalog extensions against a real Postgres (TEST_DATABASE_URL only; the suite resets it): bundles stocked as their
 * components, the RETAIL list kept apart from wholesale price lists, collections and product tags, review moderation
 * (delivered buyers only, shown after approval), product and category restrictions enforced by checkout, manual
 * orders, wholesale conversion and customer returns, and batch / expiry / serial / warranty records.
 * Needs every migration (bundles, collections, reviews, restrictions, traceability, wholesale and staff-scope tables).
 * NOT run yet: written without a database connection; only type-checked and linted.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { getCartView, getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { getBundleOptions, listBundles, removeBundle, saveBundle } from "@/modules/catalog/bundle.service";
import { createCollection, deleteDraftCollection, setCollectionPublished, updateCollection } from "@/modules/catalog/collection.service";
import { createProduct, publishProduct, updateProduct } from "@/modules/catalog/product.service";
import { getProductNotice, getProductRestrictions, getRestrictionForEdit, saveCategoryRestriction, saveProductRestriction } from "@/modules/catalog/restriction.service";
import { getPublishedCollections, getStorefrontCollection, getStorefrontListing } from "@/modules/catalog/storefront";
import { DEFAULT_COMBINATION_KEY } from "@/modules/catalog/variants";
import { placeOrder, quoteCheckout } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { getAvailability } from "@/modules/inventory/ledger";
import { addDays, businessToday, warrantyEnds } from "@/modules/inventory/traceability.rules";
import { assignTraceability, listTraceability, recordTraceability, removeTraceability, unassignTraceability } from "@/modules/inventory/traceability.service";
import { createManualOrder, listOrderableVariants } from "@/modules/orders/manual-order";
import { changeOrderStatus } from "@/modules/orders/order-workflow";
import { createReturn, requestReturnAsCustomer } from "@/modules/returns/return.service";
import { getProductReviews, listReviews, moderateReview, submitReview } from "@/modules/reviews/review.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { createAccount, setAccountStatus } from "@/modules/wholesale/account.service";
import { convertQuote } from "@/modules/wholesale/order.service";
import { createPriceList, setListPrice } from "@/modules/wholesale/price-list.service";
import { createQuote, moveQuote } from "@/modules/wholesale/quote.service";
import { addDays as addDateKeyDays, businessDateKey } from "@/modules/wholesale/rules";
import { seedCatalog, type SeededCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

// Storefront reads are "use cache" functions; outside Next their cacheTag()/cacheLife() calls would throw.
vi.mock("next/cache", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), cacheTag: () => undefined, cacheLife: () => undefined }));

let owner: StaffActor;
let catalogManager: StaffActor;
let marketing: StaffActor;
let agent: StaffActor;
let inventory: StaffActor;
let crm: StaffActor;
let businessId: string;
let catalog: SeededCatalog;
/** Written by earlier describe blocks and read by later ones (the file runs in order). */
const shared = { bundleOrderId: "", listId: "", accountId: "", quoteId: "" };

const SERUM = "SER-HYDRA-30"; // skincare → beauty (BATCH_EXPIRY), cost 520.00
const CLEANSER = "CLN-GENTLE-150"; // skincare → beauty, cost 360.00
const MUG = "HOM-MUG-4"; // home (no tracking), 1490.00
const EARBUDS = "AUD-EARBUDS-PRO"; // audio → gadgets (SERIAL)

const key = () => randomUUID().replace(/-/g, "");
let phoneSeq = 0;
const nextPhone = () => `0171${String(++phoneSeq).padStart(7, "0")}`;
const address = (district = "dhaka") => ({ name: "Karim Uddin", phone: nextPhone(), email: "", district, upazila: "Sadar", area: "", addressLine: "House 9, Road 4", note: "" });
const variantOf = (sku: string) => db.productVariant.findFirstOrThrow({ where: { businessId, sku } });
const productOf = (sku: string) => catalog.productIds[sku]!;
const balanceOf = async (variantId: string) => db.stockBalance.findFirst({ where: { variantId, warehouse: { isDefault: true } } });

async function simpleProduct(title: string, sku: string, price: string, extra: Record<string, unknown> = {}) {
  const product = await createProduct(owner, { title, primaryCategoryId: catalog.categoryIds.home!, attributes: {}, variants: [{ combinationKey: DEFAULT_COMBINATION_KEY, sku, price, isActive: true }], ...extra });
  const variant = await db.productVariant.findFirstOrThrow({ where: { productId: product.id } });
  return { productId: product.id, variantId: variant.id };
}

async function customerUser(name: string) {
  return db.user.create({ data: { id: randomUUID(), email: `buyer-${randomUUID()}@example.test`, name, kind: "CUSTOMER" } });
}

async function websiteOrder(lines: [variantId: string, quantity: number][], opts: { userId?: string; district?: string } = {}) {
  const cart = await getOrCreateCart(businessId, null, opts.userId ?? null);
  for (const [variantId, quantity] of lines) await setCartQuantity(businessId, cart.id, variantId, quantity, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: opts.userId ?? null }, { ...address(opts.district), paymentMethod: "COD", idempotencyKey: key() });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken }, include: { items: true } });
}

async function manualOrder(lines: [variantId: string, quantity: number][], district = "dhaka") {
  return createManualOrder(agent, { source: "PHONE", ...address(district), items: lines.map(([variantId, quantity]) => ({ variantId, quantity })), idempotencyKey: key() });
}

async function ship(orderId: string) {
  for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, orderId, { to });
  await changeOrderStatus(owner, orderId, { to: "SHIPPED", courierName: "Pathao (manual)", trackingCode: `PTH-${key().slice(0, 8)}` });
}

async function shipAndDeliver(orderId: string) {
  await ship(orderId);
  await changeOrderStatus(owner, orderId, { to: "DELIVERED" });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  catalogManager = await createStaffActor(businessId, "catalog_manager");
  marketing = await createStaffActor(businessId, "marketing_manager");
  agent = await createStaffActor(businessId, "order_agent");
  inventory = await createStaffActor(businessId, "inventory_operator");
  crm = await createStaffActor(businessId, "crm_agent");
  catalog = await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await saveShippingZone(owner, null, { name: "Outside Dhaka", districts: ["chattogram", "sylhet"], baseFee: "120", includedWeightGrams: 1000, extraPerKg: "20", estimate: "3–5 days" });
  for (const [sku, quantity] of [[SERUM, 10], [CLEANSER, 9], [MUG, 30], [EARBUDS, 3]] as const) {
    await adjustStock(owner, { variantId: (await variantOf(sku)).id, quantity, reason: "OPENING_BALANCE" });
  }
});

// ---------------------------------------------------------------------------------------------------------------

describe("bundles: sold as one unit, stocked as their components", () => {
  let bundle: { productId: string; variantId: string };

  it("refuses invalid contents and leaves the product an ordinary one", async () => {
    bundle = await simpleProduct("Skincare Gift Set", "SET-SKIN", "1900");
    const [serum, cleanser] = await Promise.all([variantOf(SERUM), variantOf(CLEANSER)]);
    await expect(saveBundle(catalogManager, { variantId: bundle.variantId, items: [{ componentVariantId: bundle.variantId, quantity: 1 }] })).rejects.toMatchObject({
      fieldErrors: { "items.0.componentVariantId": "A bundle cannot contain itself" },
    });
    await expect(saveBundle(catalogManager, { variantId: bundle.variantId, items: [{ componentVariantId: serum.id, quantity: 0 }] })).rejects.toMatchObject({ fieldErrors: { "items.0.quantity": "1 to 99" } });
    await expect(saveBundle(catalogManager, { variantId: bundle.variantId, items: [{ componentVariantId: serum.id, quantity: 1 }, { componentVariantId: serum.id, quantity: 2 }] })).rejects.toMatchObject({
      fieldErrors: { "items.1.componentVariantId": "Already in this bundle: change its quantity instead" },
    });
    await expect(saveBundle(catalogManager, { variantId: bundle.variantId, items: [{ componentVariantId: "no-such-variant", quantity: 1 }] })).rejects.toMatchObject({ fieldErrors: { "items.0.componentVariantId": "Choose a product" } });
    await expect(saveBundle(catalogManager, { variantId: bundle.variantId, items: [] })).rejects.toBeInstanceOf(ZodError);
    // catalog.update is needed: marketing only views the catalog, inventory operators adjust stock.
    await expect(saveBundle(marketing, { variantId: bundle.variantId, items: [{ componentVariantId: cleanser.id, quantity: 1 }] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveBundle(inventory, { variantId: bundle.variantId, items: [{ componentVariantId: cleanser.id, quantity: 1 }] })).rejects.toBeInstanceOf(ForbiddenError);

    expect((await db.product.findUniqueOrThrow({ where: { id: bundle.productId } })).productType).toBe("SIMPLE");
    expect(await db.bundleItem.count({ where: { bundleVariantId: bundle.variantId } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "bundle.saved", entityId: bundle.variantId } })).toBe(0);
  });

  it("refuses a product that holds stock of its own", async () => {
    const stocked = await simpleProduct("Mug Duo", "SET-MUG-DUO", "2500");
    await adjustStock(owner, { variantId: stocked.variantId, quantity: 1, reason: "OPENING_BALANCE" });
    await expect(saveBundle(owner, { variantId: stocked.variantId, items: [{ componentVariantId: (await variantOf(MUG)).id, quantity: 2 }] })).rejects.toMatchObject({ fieldErrors: { variantId: "Has stock of its own" } });
    expect((await db.product.findUniqueOrThrow({ where: { id: stocked.productId } })).productType).toBe("SIMPLE");
    expect(await db.bundleItem.count({ where: { bundleVariantId: stocked.variantId } })).toBe(0);
  });

  it("saves the contents, makes the product a BUNDLE and derives cost and availability from the components", async () => {
    const [serum, cleanser] = await Promise.all([variantOf(SERUM), variantOf(CLEANSER)]);
    await saveBundle(catalogManager, { variantId: bundle.variantId, items: [{ componentVariantId: serum.id, quantity: 1 }, { componentVariantId: cleanser.id, quantity: 2 }] });
    expect((await db.product.findUniqueOrThrow({ where: { id: bundle.productId } })).productType).toBe("BUNDLE");
    const items = await db.bundleItem.findMany({ where: { bundleVariantId: bundle.variantId }, orderBy: { quantity: "asc" } });
    expect(items.map((i) => [i.componentVariantId, i.quantity])).toEqual([[serum.id, 1], [cleanser.id, 2]]);
    expect(await db.auditLog.count({ where: { action: "bundle.saved", entityId: bundle.variantId } })).toBe(1);

    // 10 serums and 9 cleansers: the cleanser (2 a set) runs out first.
    expect((await getAvailability(db, businessId, [bundle.variantId])).get(bundle.variantId)).toMatchObject({ trackInventory: true, available: 4 });
    const row = (await listBundles(owner, { q: "SET-SKIN" })).rows.find((r) => r.variantId === bundle.variantId)!;
    expect(row).toMatchObject({ priceMinor: 190_000, costMinor: 52_000 + 2 * 36_000, available: 4 });
    expect(row.items).toHaveLength(2);

    const options = await getBundleOptions(catalogManager);
    expect(options.components.map((o) => o.id)).not.toContain(bundle.variantId);
    expect(options.bundles.map((o) => o.id)).not.toContain(serum.id);
  });

  it("never nests bundles, and holds no stock or batch records of its own", async () => {
    const outer = await simpleProduct("Double Gift", "SET-DOUBLE", "3500");
    await expect(saveBundle(owner, { variantId: outer.variantId, items: [{ componentVariantId: bundle.variantId, quantity: 1 }] })).rejects.toMatchObject({
      fieldErrors: { "items.0.componentVariantId": "A bundle cannot contain another bundle" },
    });
    // A component cannot become a bundle itself.
    const [serum, cleanser] = await Promise.all([variantOf(SERUM), variantOf(CLEANSER)]);
    await expect(saveBundle(owner, { variantId: serum.id, items: [{ componentVariantId: cleanser.id, quantity: 1 }] })).rejects.toMatchObject({ fieldErrors: { variantId: "Part of another bundle" } });
    expect((await db.product.findUniqueOrThrow({ where: { id: productOf(SERUM) } })).productType).toBe("SIMPLE");

    await expect(adjustStock(owner, { variantId: bundle.variantId, quantity: 5, reason: "OPENING_BALANCE" })).rejects.toBeInstanceOf(ValidationError);
    expect(await balanceOf(bundle.variantId)).toBeNull();
    // Make every other reason to refuse disappear, so only "it is a bundle" can refuse the batch record.
    const before = await db.productVariant.findUniqueOrThrow({ where: { id: bundle.variantId }, select: { trackInventory: true, product: { select: { trackingMode: true } } } });
    await db.product.update({ where: { id: bundle.productId }, data: { trackingMode: "BATCH_EXPIRY" } });
    await db.productVariant.update({ where: { id: bundle.variantId }, data: { trackInventory: true } });
    try {
      await expect(recordTraceability(owner, { variantId: bundle.variantId, batchNo: "X", expiryDate: "2030-01-01", quantity: "1" })).rejects.toMatchObject({ fieldErrors: { variantId: "Not tracked by batch or serial" } });
    } finally {
      await db.product.update({ where: { id: bundle.productId }, data: { trackingMode: before.product.trackingMode } });
      await db.productVariant.update({ where: { id: bundle.variantId }, data: { trackInventory: before.trackInventory } });
    }
  });

  it("is sold through checkout as one line that reserves, then consumes, its components", async () => {
    await publishProduct(owner, bundle.productId);
    const [serum, cleanser] = await Promise.all([variantOf(SERUM), variantOf(CLEANSER)]);
    const cart = await getOrCreateCart(businessId, null, null);
    await expect(setCartQuantity(businessId, cart.id, bundle.variantId, 5, "set")).rejects.toThrow(/Only 4 of Skincare Gift Set are available/);
    await setCartQuantity(businessId, cart.id, bundle.variantId, 2, "set");
    const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address(), paymentMethod: "COD", idempotencyKey: key() });
    const order = await db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken }, include: { items: true, reservations: true } });
    shared.bundleOrderId = order.id;

    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({ variantId: bundle.variantId, quantity: 2, unitPriceMinor: 190_000, unitCostMinor: 124_000 });
    expect(order.reservations.map((r) => [r.variantId, r.quantity]).sort()).toEqual([[serum.id, 2], [cleanser.id, 4]].sort());
    expect(await balanceOf(serum.id)).toMatchObject({ onHand: 10, reserved: 2 });
    expect(await balanceOf(cleanser.id)).toMatchObject({ onHand: 9, reserved: 4 });
    expect((await getAvailability(db, businessId, [bundle.variantId])).get(bundle.variantId)!.available).toBe(2);

    await ship(order.id);
    expect(await balanceOf(serum.id)).toMatchObject({ onHand: 8, reserved: 0 });
    expect(await balanceOf(cleanser.id)).toMatchObject({ onHand: 5, reserved: 0 });
    expect(await balanceOf(bundle.variantId)).toBeNull();
  });

  it("locks the contents once ordered, but a save with the same contents still passes", async () => {
    const [serum, cleanser] = await Promise.all([variantOf(SERUM), variantOf(CLEANSER)]);
    await expect(saveBundle(owner, { variantId: bundle.variantId, items: [{ componentVariantId: serum.id, quantity: 2 }] })).rejects.toBeInstanceOf(ConflictError);
    await expect(removeBundle(owner, bundle.variantId)).rejects.toBeInstanceOf(ConflictError);
    await expect(saveBundle(owner, { variantId: bundle.variantId, items: [{ componentVariantId: cleanser.id, quantity: 2 }, { componentVariantId: serum.id, quantity: 1 }] })).resolves.toEqual({ variantId: bundle.variantId });
    expect(await db.bundleItem.count({ where: { bundleVariantId: bundle.variantId } })).toBe(2);
    expect((await db.product.findUniqueOrThrow({ where: { id: bundle.productId } })).productType).toBe("BUNDLE");
  });

  it("empties a never-ordered bundle and makes its product SIMPLE again", async () => {
    const trial = await simpleProduct("Trial Set", "SET-TRIAL", "999");
    await saveBundle(owner, { variantId: trial.variantId, items: [{ componentVariantId: (await variantOf(MUG)).id, quantity: 1 }] });
    await removeBundle(owner, trial.variantId);
    expect((await db.product.findUniqueOrThrow({ where: { id: trial.productId } })).productType).toBe("SIMPLE");
    expect(await db.bundleItem.count({ where: { bundleVariantId: trial.variantId } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "bundle.removed", entityId: trial.variantId } })).toBe(1);
    await expect(removeBundle(owner, trial.variantId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeBundle(marketing, bundle.variantId)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("price lists: the storefront's RETAIL list is separate from wholesale lists", () => {
  it("prices a wholesale quote from its list while every retail path keeps the RETAIL price", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "wholesale", enabled: true } });
    const mug = await variantOf(MUG);
    const listId = (await createPriceList(owner, { name: "Dealers", code: "DEALER" })).id;
    await setListPrice(owner, listId, { variantId: mug.id, amount: "1000" });
    shared.listId = listId;

    const retail = await db.priceList.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "RETAIL" } } });
    expect((await db.variantPrice.findUniqueOrThrow({ where: { priceListId_variantId: { priceListId: listId, variantId: mug.id } } })).amountMinor).toBe(100_000);
    expect((await db.variantPrice.findUniqueOrThrow({ where: { priceListId_variantId: { priceListId: retail.id, variantId: mug.id } } })).amountMinor).toBe(149_000);
    expect((await db.product.findUniqueOrThrow({ where: { id: productOf(MUG) } })).priceFromMinor).toBe(149_000);

    const cart = await getOrCreateCart(businessId, null, null);
    await setCartQuantity(businessId, cart.id, mug.id, 1, "set");
    expect((await getCartView(db, businessId, cart.token)).lines.find((l) => l.variantId === mug.id)!.unitPriceMinor).toBe(149_000);
    expect((await listOrderableVariants(agent)).find((v) => v.id === mug.id)!.priceMinor).toBe(149_000);

    const customer = await db.customer.create({ data: { businessId, name: "Dealer Shop", phoneE164: "+8801811111111" } });
    const { id: accountId } = await createAccount(owner, { customerId: customer.id, companyName: "Dealer Shop", priceListId: listId, paymentTermsDays: 30, minOrder: "", creditLimit: "100000", note: "" });
    await setAccountStatus(owner, accountId, { to: "ACTIVE" });
    const { id: quoteId } = await createQuote(owner, { accountId, validUntil: "", deliveryFee: "0", note: "", items: [{ variantId: mug.id, quantity: 2 }] });
    expect((await db.quoteItem.findFirstOrThrow({ where: { quoteId } })).unitPriceMinor).toBe(100_000);
    shared.accountId = accountId;
    shared.quoteId = quoteId;
  });

  it("never lets the wholesale screens change the RETAIL list, and needs wholesale.manage", async () => {
    const mug = await variantOf(MUG);
    const retail = await db.priceList.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "RETAIL" } } });
    await expect(setListPrice(owner, retail.id, { variantId: mug.id, amount: "1" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(createPriceList(owner, { name: "Retail again", code: "retail" })).rejects.toBeInstanceOf(ValidationError);
    await expect(setListPrice(catalogManager, shared.listId, { variantId: mug.id, amount: "900" })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await db.variantPrice.findUniqueOrThrow({ where: { priceListId_variantId: { priceListId: retail.id, variantId: mug.id } } })).amountMinor).toBe(149_000);
    expect((await db.variantPrice.findUniqueOrThrow({ where: { priceListId_variantId: { priceListId: shared.listId, variantId: mug.id } } })).amountMinor).toBe(100_000);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("product tags", () => {
  const tagged = { title: "Ceramic Gift Bowl", sku: "HOM-BOWL" };
  let productId: string;

  it("refuses invalid or too many tags and writes nothing", async () => {
    await expect(simpleProduct(tagged.title, tagged.sku, "990", { tags: "ok, bad!tag" })).rejects.toMatchObject({ fieldErrors: { tags: expect.stringContaining("bad!tag") } });
    const many = Array.from({ length: 21 }, (_, i) => `tag${i}`).join(", ");
    await expect(simpleProduct(tagged.title, tagged.sku, "990", { tags: many })).rejects.toMatchObject({ fieldErrors: { tags: "At most 20 tags" } });
    expect(await db.product.count({ where: { businessId, title: tagged.title } })).toBe(0);
  });

  it("stores normalized, de-duplicated tags and keeps them when an edit leaves them out", async () => {
    const input = { title: tagged.title, primaryCategoryId: catalog.categoryIds.home!, attributes: {}, variants: [{ combinationKey: DEFAULT_COMBINATION_KEY, sku: tagged.sku, price: "990", isActive: true }] };
    productId = (await createProduct(owner, { ...input, tags: "#Gift Idea, gift idea, Eid_Sale, উপহার" })).id;
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).tags).toEqual(["gift-idea", "eid-sale", "উপহার"]);
    await updateProduct(owner, productId, { ...input, title: `${tagged.title} XL` });
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).tags).toEqual(["gift-idea", "eid-sale", "উপহার"]);
  });

  it("filters and searches the storefront by tag, published products only", async () => {
    expect((await getStorefrontListing({ tags: ["gift-idea"] }))!.items.map((i) => i.id)).not.toContain(productId);
    await publishProduct(owner, productId);
    const listing = (await getStorefrontListing({ tags: ["gift-idea"] }))!;
    expect(listing.items.map((i) => i.id)).toEqual([productId]);
    expect(listing.tags).toEqual(expect.arrayContaining([{ tag: "gift-idea", count: 1 }]));
    expect((await getStorefrontListing({ q: "Gift idea" }))!.items.map((i) => i.id)).toContain(productId);
    expect((await getStorefrontListing({ tags: ["no-such-tag"] }))!.items).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("collections", () => {
  let collectionId: string;

  it("needs catalog.create, own products and unique entries, and writes nothing when refused", async () => {
    const ids = [productOf(MUG), productOf(SERUM)];
    await expect(createCollection(marketing, { name: "Eid Picks", productIds: ids })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createCollection(catalogManager, { name: "Eid Picks", productIds: [ids[0]!, ids[0]!] })).rejects.toBeInstanceOf(ZodError);
    await expect(createCollection(catalogManager, { name: "Eid Picks", productIds: [...ids, "no-such-product"] })).rejects.toMatchObject({ fieldErrors: { productIds: "Remove the missing product" } });
    await expect(createCollection(catalogManager, { name: "Eid Picks", slug: "Not A Slug!", productIds: ids })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.collection.count({ where: { businessId } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "collection.created" } })).toBe(0);
  });

  it("creates a draft in the curated order and refuses a second one with the same slug", async () => {
    const created = await createCollection(catalogManager, { name: "Eid Picks", productIds: [productOf(MUG), productOf(SERUM), productOf("HOM-CUSHION")] });
    collectionId = created.id;
    expect(created).toMatchObject({ slug: "eid-picks", status: "DRAFT" });
    const rows = await db.collectionProduct.findMany({ where: { collectionId }, orderBy: { sortOrder: "asc" } });
    expect(rows.map((r) => [r.productId, r.sortOrder])).toEqual([[productOf(MUG), 0], [productOf(SERUM), 1], [productOf("HOM-CUSHION"), 2]]);
    await expect(createCollection(catalogManager, { name: "Eid picks", productIds: [] })).rejects.toMatchObject({ fieldErrors: { slug: "Already used by another collection" } });
    expect(await db.collection.count({ where: { businessId } })).toBe(1);
    expect(await getStorefrontCollection("eid-picks")).toBeNull();
  });

  it("refuses to publish an empty collection and rolls the status back", async () => {
    const empty = await createCollection(owner, { name: "Empty Shelf", productIds: [] });
    await expect(setCollectionPublished(owner, empty.id, true)).rejects.toBeInstanceOf(ValidationError);
    expect((await db.collection.findUniqueOrThrow({ where: { id: empty.id } })).status).toBe("DRAFT");
    expect(await db.auditLog.count({ where: { action: "collection.published", entityId: empty.id } })).toBe(0);
    await expect(setCollectionPublished(marketing, collectionId, true)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("shows a published collection's published products in the curated order", async () => {
    await setCollectionPublished(catalogManager, collectionId, true);
    await expect(setCollectionPublished(catalogManager, collectionId, true)).rejects.toBeInstanceOf(ConflictError);
    const shown = (await getStorefrontCollection("eid-picks"))!;
    // The cushion is a draft product, so it is left out.
    expect(shown.items.map((i) => i.id)).toEqual([productOf(MUG), productOf(SERUM)]);
    const published = await getPublishedCollections();
    expect(published.map((c) => c.slug)).toContain("eid-picks");
    expect(published.map((c) => c.slug)).not.toContain("empty-shelf");
  });

  it("guards edits: a published collection keeps a product, and a stale version is refused", async () => {
    const current = await db.collection.findUniqueOrThrow({ where: { id: collectionId } });
    await expect(updateCollection(owner, collectionId, { name: "Eid Picks", productIds: [] })).rejects.toMatchObject({ fieldErrors: { productIds: "Add at least one product" } });
    await expect(updateCollection(owner, collectionId, { name: "Eid Picks", productIds: [productOf(SERUM), productOf(MUG)], updatedAt: new Date(current.updatedAt.getTime() - 60_000).toISOString() })).rejects.toBeInstanceOf(ConflictError);
    expect((await db.collectionProduct.findMany({ where: { collectionId }, orderBy: { sortOrder: "asc" } })).map((r) => r.productId)).toEqual([productOf(MUG), productOf(SERUM), productOf("HOM-CUSHION")]);

    await updateCollection(owner, collectionId, { name: "Eid Picks", productIds: [productOf(SERUM), productOf(MUG)], updatedAt: current.updatedAt.toISOString() });
    expect((await getStorefrontCollection("eid-picks"))!.items.map((i) => i.id)).toEqual([productOf(SERUM), productOf(MUG)]);
  });

  it("deletes drafts only, never the products", async () => {
    await expect(deleteDraftCollection(owner, collectionId)).rejects.toBeInstanceOf(ConflictError);
    await setCollectionPublished(owner, collectionId, false);
    await expect(deleteDraftCollection(catalogManager, collectionId)).resolves.toBeUndefined();
    expect(await db.collection.findUnique({ where: { id: collectionId } })).toBeNull();
    expect(await db.collectionProduct.count({ where: { collectionId } })).toBe(0);
    expect(await db.product.count({ where: { id: { in: [productOf(SERUM), productOf(MUG)] } } })).toBe(2);
    expect(await getStorefrontCollection("eid-picks")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("review moderation", () => {
  let buyer: { id: string; name: string };
  let otherBuyer: { id: string; name: string };
  let deliveredNumber: string;
  let reviewId: string;
  let otherReviewId: string;
  const mugProduct = () => productOf(MUG);
  const review = (orderNumber: string, extra: Record<string, unknown> = {}) => ({ orderNumber, productId: mugProduct(), rating: 5, title: "Lovely", body: "Sturdy mugs, the glaze is beautiful.", ...extra });

  it("accepts reviews only from the buyer of a delivered order containing the product", async () => {
    buyer = await customerUser("Rahim Uddin Ahmed");
    otherBuyer = await customerUser("Salma Begum");
    const mug = await variantOf(MUG);

    const pending = await websiteOrder([[mug.id, 1]], { userId: buyer.id });
    await expect(submitReview(businessId, buyer, review(pending.number))).rejects.toMatchObject({ code: "NOT_DELIVERED" });

    const delivered = await websiteOrder([[mug.id, 1]], { userId: buyer.id });
    await shipAndDeliver(delivered.id);
    deliveredNumber = delivered.number;
    expect((await db.order.findUniqueOrThrow({ where: { id: delivered.id } })).deliveredAt).not.toBeNull();
    // Someone else's order, or a product that is not in the order.
    await expect(submitReview(businessId, otherBuyer, review(deliveredNumber))).rejects.toBeInstanceOf(NotFoundError);
    await expect(submitReview(businessId, buyer, review(deliveredNumber, { productId: productOf(SERUM) }))).rejects.toBeInstanceOf(NotFoundError);
    // Validation happens before anything is read.
    await expect(submitReview(businessId, buyer, review(deliveredNumber, { body: "short" }))).rejects.toBeInstanceOf(ZodError);
    await expect(submitReview(businessId, buyer, review(deliveredNumber, { rating: 6 }))).rejects.toBeInstanceOf(ZodError);
    expect(await db.productReview.count({ where: { businessId } })).toBe(0);

    await submitReview(businessId, buyer, review(deliveredNumber));
    const row = await db.productReview.findFirstOrThrow({ where: { businessId, userId: buyer.id } });
    expect(row).toMatchObject({ status: "PENDING", authorName: "Rahim A.", rating: 5, productId: mugProduct(), moderatedAt: null });
    reviewId = row.id;
    await expect(submitReview(businessId, buyer, review(deliveredNumber, { body: "Writing a second review now." }))).rejects.toBeInstanceOf(ConflictError);
    expect(await db.productReview.count({ where: { businessId } })).toBe(1);
  });

  it("shows nothing until a moderator approves, and hides rejected reviews", async () => {
    expect(await getProductReviews(mugProduct())).toEqual({ count: 0, average: null, reviews: [] });
    const mug = await variantOf(MUG);
    const order = await websiteOrder([[mug.id, 1]], { userId: otherBuyer.id });
    await shipAndDeliver(order.id);
    await submitReview(businessId, otherBuyer, review(order.number, { rating: 2, title: "", body: "One mug arrived chipped." }));
    otherReviewId = (await db.productReview.findFirstOrThrow({ where: { userId: otherBuyer.id } })).id;
    expect((await listReviews(owner, { status: "PENDING" })).counts).toMatchObject({ PENDING: 2 });

    await expect(moderateReview(catalogManager, reviewId, { to: "APPROVED" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(moderateReview(owner, reviewId, { to: "PENDING" })).rejects.toBeInstanceOf(ZodError);
    expect((await db.productReview.findUniqueOrThrow({ where: { id: reviewId } })).status).toBe("PENDING");

    await moderateReview(owner, reviewId, { to: "APPROVED" });
    await moderateReview(owner, otherReviewId, { to: "REJECTED" });
    const shown = await getProductReviews(mugProduct());
    expect(shown).toMatchObject({ count: 1, average: 5 });
    expect(shown.reviews.map((r) => r.id)).toEqual([reviewId]);
    expect(shown.reviews[0]).toMatchObject({ authorName: "Rahim A.", title: "Lovely" });
    expect(await db.productReview.findUniqueOrThrow({ where: { id: reviewId } })).toMatchObject({ status: "APPROVED", moderatedById: owner.userId });
    expect(await db.auditLog.count({ where: { action: "review.approved", entityId: reviewId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "review.rejected", entityId: otherReviewId } })).toBe(1);
  });

  it("refuses the same decision twice but lets a decision be reversed", async () => {
    await expect(moderateReview(owner, reviewId, { to: "APPROVED" })).rejects.toBeInstanceOf(ConflictError);
    await expect(moderateReview(owner, otherReviewId, { to: "REJECTED" })).rejects.toBeInstanceOf(ConflictError);
    await expect(moderateReview(owner, "no-such-review", { to: "APPROVED" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.auditLog.count({ where: { action: { in: ["review.approved", "review.rejected"] } } })).toBe(2);

    await moderateReview(owner, otherReviewId, { to: "APPROVED" });
    expect(await getProductReviews(mugProduct())).toMatchObject({ count: 2, average: 3.5 });
    await moderateReview(owner, reviewId, { to: "REJECTED" });
    const shown = await getProductReviews(mugProduct());
    expect(shown).toMatchObject({ count: 1, average: 2 });
    expect(shown.reviews.map((r) => r.id)).toEqual([otherReviewId]);
    expect((await listReviews(owner, {})).counts).toMatchObject({ APPROVED: 1, REJECTED: 1 });
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("batch, expiry, serial and warranty records", () => {
  const today = businessToday(new Date());
  const day = (n: number) => addDays(today, n).toISOString().slice(0, 10);
  let lipstickId: string;

  beforeAll(async () => {
    lipstickId = (await db.productVariant.findFirstOrThrow({ where: { productId: productOf("LIP-VELVET"), title: "Ruby Red" } })).id;
    await adjustStock(owner, { variantId: lipstickId, quantity: 10, reason: "OPENING_BALANCE" });
  });

  it("needs inventory.adjust to record and inventory.view to list", async () => {
    await expect(recordTraceability(catalogManager, { variantId: lipstickId, batchNo: "B-1", expiryDate: day(200), quantity: "1" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listTraceability(crm, {})).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.traceability.count({ where: { businessId } })).toBe(0);
  });

  it("validates batch entries and products without tracking", async () => {
    await expect(recordTraceability(owner, { variantId: (await variantOf(MUG)).id, batchNo: "B-1", expiryDate: day(200), quantity: "1" })).rejects.toMatchObject({ fieldErrors: { variantId: "Not tracked by batch or serial" } });
    await expect(recordTraceability(owner, { variantId: lipstickId })).rejects.toMatchObject({ fieldErrors: { batchNo: "Enter the batch number", expiryDate: "Enter the expiry date", quantity: "Enter a whole number of units" } });
    await expect(recordTraceability(owner, { variantId: lipstickId, batchNo: "B-1", expiryDate: "2027-02-30", quantity: "1" })).rejects.toMatchObject({ fieldErrors: { expiryDate: "Enter a valid date" } });
    await expect(recordTraceability(owner, { variantId: lipstickId, batchNo: "B-1", expiryDate: day(200), quantity: "1", warrantyMonths: "121" })).rejects.toBeInstanceOf(ZodError);
    await expect(recordTraceability(owner, { variantId: lipstickId, batchNo: "B-1", expiryDate: day(200), quantity: "11" })).rejects.toMatchObject({ fieldErrors: { quantity: "Only 10 of 10 units on hand are not recorded yet" } });
    expect(await db.traceability.count({ where: { businessId } })).toBe(0);
  });

  it("records batches up to what is on hand and sorts them by expiry state", async () => {
    await expect(recordTraceability(inventory, { variantId: lipstickId, batchNo: "B-OK", lotNo: "L-7", expiryDate: day(200), quantity: "2" })).resolves.toEqual({ units: 2 });
    await recordTraceability(inventory, { variantId: lipstickId, batchNo: "B-SOON", expiryDate: day(10), quantity: "2" });
    await recordTraceability(inventory, { variantId: lipstickId, batchNo: "B-OLD", expiryDate: day(-1), quantity: "2" });
    await expect(recordTraceability(inventory, { variantId: lipstickId, batchNo: "B-MORE", expiryDate: day(200), quantity: "5" })).rejects.toMatchObject({ fieldErrors: { quantity: "Only 4 of 10 units on hand are not recorded yet" } });

    const rows = await db.traceability.findMany({ where: { variantId: lipstickId }, orderBy: { batchNo: "asc" } });
    expect(rows.map((r) => [r.batchNo, r.quantity])).toEqual([["B-OK", 2], ["B-OLD", 2], ["B-SOON", 2]]);
    expect(rows.find((r) => r.batchNo === "B-OK")).toMatchObject({ lotNo: "L-7", serialNo: null, orderItemId: null, expiryDate: addDays(today, 200) });
    expect(await db.auditLog.count({ where: { action: "traceability.recorded", entityId: lipstickId } })).toBe(3);
    // Records never move stock.
    expect(await balanceOf(lipstickId)).toMatchObject({ onHand: 10, reserved: 0 });

    const expiring = await listTraceability(owner, { filter: "expiring" });
    expect(expiring.rows.map((r) => r.batchNo)).toEqual(["B-SOON"]);
    expect(expiring.rows[0]!.expiry).toBe("soon");
    const expired = await listTraceability(owner, { filter: "expired" });
    expect(expired.rows.map((r) => [r.batchNo, r.expiry])).toEqual([["B-OLD", "expired"]]);
    expect(expired.counts).toEqual({ expiring: 1, expired: 1 });
  });

  it("keeps staff limited to another warehouse away from these records", async () => {
    const limited = await createStaffActor(businessId, "inventory_operator");
    const second = await db.warehouse.create({ data: { businessId, code: "WH2", name: "Second warehouse" } });
    const staff = await db.staffMember.findFirstOrThrow({ where: { userId: limited.userId } });
    await db.staffScope.create({ data: { staffId: staff.id, assignedOnly: false, warehouseIds: [second.id], locationIds: [] } });
    const before = await db.traceability.count({ where: { businessId } });
    await expect(recordTraceability(limited, { variantId: lipstickId, batchNo: "B-X", expiryDate: day(200), quantity: "1" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    const main = await db.warehouse.findFirstOrThrow({ where: { businessId, isDefault: true } });
    await expect(recordTraceability(limited, { variantId: lipstickId, warehouseId: main.id, batchNo: "B-X", expiryDate: day(200), quantity: "1" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect((await listTraceability(limited, { filter: "all" })).total).toBe(0);
    expect(await db.traceability.count({ where: { businessId } })).toBe(before);
  });

  it("records serial numbers once each, with warranty, up to what is on hand", async () => {
    const earbuds = (await variantOf(EARBUDS)).id;
    await expect(recordTraceability(owner, { variantId: earbuds, serials: "" })).rejects.toMatchObject({ fieldErrors: { serials: "Enter at least one serial number" } });
    await expect(recordTraceability(owner, { variantId: earbuds, serials: "x-1, X-1" })).rejects.toMatchObject({ fieldErrors: { serials: "Entered twice: X-1" } });
    await expect(recordTraceability(owner, { variantId: earbuds, serials: "sn-1\n SN-2 ", warrantyMonths: "12" })).resolves.toEqual({ units: 2 });
    const rows = await db.traceability.findMany({ where: { variantId: earbuds }, orderBy: { serialNo: "asc" } });
    expect(rows.map((r) => [r.serialNo, r.quantity, r.warrantyMonths, r.batchNo])).toEqual([["SN-1", 1, 12, null], ["SN-2", 1, 12, null]]);

    await expect(recordTraceability(owner, { variantId: earbuds, serials: "sn-1" })).rejects.toMatchObject({ fieldErrors: { serials: "Already recorded: SN-1" } });
    await expect(recordTraceability(owner, { variantId: earbuds, serials: "SN-3\nSN-4" })).rejects.toMatchObject({ fieldErrors: { serials: "Only 1 of 3 units on hand are not recorded yet" } });
    expect(await db.traceability.count({ where: { variantId: earbuds } })).toBe(2);
  });

  it("links serials to shipped orders only, with the warranty counted from delivery", async () => {
    const earbuds = (await variantOf(EARBUDS)).id;
    const sn1 = await db.traceability.findFirstOrThrow({ where: { businessId, serialNo: "SN-1" } });
    const sn2 = await db.traceability.findFirstOrThrow({ where: { businessId, serialNo: "SN-2" } });
    const sold = await manualOrder([[earbuds, 1]]);
    const unshipped = await manualOrder([[earbuds, 1]]);
    await shipAndDeliver(sold.id);

    await expect(assignTraceability(owner, sn2.id, { orderNumber: unshipped.number, quantity: 1 })).rejects.toMatchObject({ fieldErrors: { orderNumber: "Only shipped orders" } });
    const bundleOrder = await db.order.findUniqueOrThrow({ where: { id: shared.bundleOrderId } });
    await expect(assignTraceability(owner, sn2.id, { orderNumber: bundleOrder.number, quantity: 1 })).rejects.toMatchObject({ fieldErrors: { orderNumber: "The product is not in this order" } });
    await expect(assignTraceability(owner, sn2.id, { orderNumber: sold.number, quantity: 2 })).rejects.toMatchObject({ fieldErrors: { quantity: "At most 1" } });
    await expect(assignTraceability(owner, sn2.id, { orderNumber: "ORD-NOPE", quantity: 1 })).rejects.toMatchObject({ fieldErrors: { orderNumber: "No order has this number" } });
    await expect(assignTraceability(catalogManager, sn1.id, { orderNumber: sold.number, quantity: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.traceability.count({ where: { variantId: earbuds, orderItemId: { not: null } } })).toBe(0);

    await expect(assignTraceability(owner, sn1.id, { orderNumber: sold.number.toLowerCase(), quantity: 1 })).resolves.toEqual({ orderNumber: sold.number });
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: sold.id } });
    expect((await db.traceability.findUniqueOrThrow({ where: { id: sn1.id } })).orderItemId).toBe(item.id);
    await expect(assignTraceability(owner, sn1.id, { orderNumber: sold.number, quantity: 1 })).rejects.toBeInstanceOf(ConflictError);
    // The order line needs one unit, and it now has it.
    await expect(assignTraceability(owner, sn2.id, { orderNumber: sold.number, quantity: 1 })).rejects.toMatchObject({ fieldErrors: { quantity: "All units of this order are linked" } });

    const delivered = (await db.order.findUniqueOrThrow({ where: { id: sold.id } })).deliveredAt!;
    const listed = (await listTraceability(owner, { filter: "assigned", q: "SN-1" })).rows;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ serialNo: "SN-1", order: { id: sold.id, number: sold.number }, warrantyMonths: 12, warrantyUntil: warrantyEnds(businessToday(delivered), 12), inWarranty: true, expiry: "none" });
  });

  it("takes a serial off an order only while it fits what is on hand, and keeps linked records", async () => {
    const earbuds = (await variantOf(EARBUDS)).id;
    const sn1 = await db.traceability.findFirstOrThrow({ where: { businessId, serialNo: "SN-1" } });
    // One unit shipped: 2 on hand, SN-2 and SN-3 now account for both.
    expect(await balanceOf(earbuds)).toMatchObject({ onHand: 2 });
    await recordTraceability(owner, { variantId: earbuds, serials: "SN-3" });
    await expect(unassignTraceability(owner, sn1.id)).rejects.toMatchObject({ code: "OVER_ON_HAND" });
    expect((await db.traceability.findUniqueOrThrow({ where: { id: sn1.id } })).orderItemId).not.toBeNull();

    await expect(removeTraceability(owner, sn1.id, { reason: "Entered by mistake" })).rejects.toBeInstanceOf(ConflictError);
    const sn3 = await db.traceability.findFirstOrThrow({ where: { businessId, serialNo: "SN-3" } });
    await expect(removeTraceability(owner, sn3.id, { reason: "x" })).rejects.toBeInstanceOf(ZodError);
    await removeTraceability(owner, sn3.id, { reason: "Entered by mistake" });
    expect(await db.traceability.findUnique({ where: { id: sn3.id } })).toBeNull();
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "traceability.removed", entityId: sn3.id } })).toMatchObject({ reason: "Entered by mistake" });

    await unassignTraceability(owner, sn1.id);
    expect((await db.traceability.findUniqueOrThrow({ where: { id: sn1.id } })).orderItemId).toBeNull();
    await expect(unassignTraceability(owner, sn1.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("links a batch component to a shipped bundle line, splitting the batch", async () => {
    const serum = (await variantOf(SERUM)).id;
    await recordTraceability(owner, { variantId: serum, batchNo: "S-1", expiryDate: day(400), quantity: "3" });
    const batch = await db.traceability.findFirstOrThrow({ where: { variantId: serum, batchNo: "S-1" } });
    const bundleOrder = await db.order.findUniqueOrThrow({ where: { id: shared.bundleOrderId }, include: { items: true } });

    await assignTraceability(owner, batch.id, { orderNumber: bundleOrder.number, quantity: 1 });
    const parts = await db.traceability.findMany({ where: { variantId: serum, batchNo: "S-1" }, orderBy: { quantity: "desc" } });
    expect(parts.map((p) => [p.quantity, p.orderItemId])).toEqual([[2, null], [1, bundleOrder.items[0]!.id]]);
    expect(parts[1]).toMatchObject({ expiryDate: batch.expiryDate, warehouseId: batch.warehouseId });
    // Two bundles hold one serum each: one more unit is still to link.
    await expect(assignTraceability(owner, batch.id, { orderNumber: bundleOrder.number, quantity: 2 })).rejects.toMatchObject({ fieldErrors: { quantity: "At most 1 still to link" } });
    expect((await db.traceability.findUniqueOrThrow({ where: { id: batch.id } })).quantity).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe("product restrictions", () => {
  const ordersCount = () => db.order.count({ where: { businessId } });

  it("needs catalog.update and known districts, and writes nothing when refused", async () => {
    await expect(saveProductRestriction(agent, productOf(MUG), { blockedDistricts: ["chattogram"] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveProductRestriction(owner, productOf(MUG), { blockedDistricts: ["atlantis"] })).rejects.toMatchObject({ fieldErrors: { blockedDistricts: "Unknown district" } });
    await expect(saveProductRestriction(owner, productOf(MUG), { note: "x".repeat(301) })).rejects.toBeInstanceOf(ZodError);
    await expect(saveProductRestriction(owner, "no-such-product", { blockedDistricts: ["chattogram"] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveCategoryRestriction(catalogManager, "no-such-category", { nonReturnable: true })).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.productRestriction.count()).toBe(0);
    expect(await db.categoryRestriction.count()).toBe(0);
  });

  it("stores product and category rules, and unites them with every ancestor category", async () => {
    await saveProductRestriction(catalogManager, productOf(MUG), { blockedDistricts: ["chattogram", "chattogram"], nonReturnable: false, complianceTags: "Fragile, fragile , Glass", note: "Ships in a padded box." });
    expect(await db.productRestriction.findUniqueOrThrow({ where: { productId: productOf(MUG) } })).toMatchObject({ blockedDistricts: ["chattogram"], nonReturnable: false, complianceTags: ["Fragile", "Glass"], note: "Ships in a padded box." });
    await saveCategoryRestriction(owner, catalog.categoryIds.beauty!, { nonReturnable: true, complianceTags: "Cosmetic" });
    await saveCategoryRestriction(owner, catalog.categoryIds.gadgets!, { blockedDistricts: ["sylhet"] });
    expect(await db.auditLog.count({ where: { action: { in: ["product.restrictions_changed", "category.restrictions_changed"] } } })).toBe(3);

    const rules = await getProductRestrictions(businessId, [productOf(MUG), productOf(SERUM), productOf(EARBUDS), productOf("KRT-CLASSIC"), null]);
    expect(rules.get(productOf(MUG))).toEqual({ blockedDistricts: ["chattogram"], nonReturnable: false, complianceTags: ["Fragile", "Glass"] });
    // Serum: skincare → beauty. Earbuds: audio → gadgets.
    expect(rules.get(productOf(SERUM))).toEqual({ blockedDistricts: [], nonReturnable: true, complianceTags: ["Cosmetic"] });
    expect(rules.get(productOf(EARBUDS))).toMatchObject({ blockedDistricts: ["sylhet"], nonReturnable: false });
    expect(rules.has(productOf("KRT-CLASSIC"))).toBe(false);

    const edit = (await getRestrictionForEdit(owner, productOf(SERUM)))!;
    expect(edit).toMatchObject({ blockedDistricts: [], nonReturnable: false, complianceTags: [], note: "" });
    expect(edit.inherited).toEqual([expect.objectContaining({ categoryId: catalog.categoryIds.beauty, categoryName: "Beauty", nonReturnable: true, complianceTags: ["Cosmetic"] })]);
    expect(await getProductNotice(productOf(MUG))).toEqual({ nonReturnable: false, blockedDistrictNames: ["Chattogram"], note: "Ships in a padded box." });
  });

  it("refuses website checkout to a blocked district without writing an order, and allows others", async () => {
    const mug = await variantOf(MUG);
    const cart = await getOrCreateCart(businessId, null, null);
    await setCartQuantity(businessId, cart.id, mug.id, 1, "set");
    const quote = await quoteCheckout(businessId, cart.token, "chattogram");
    expect(quote.deliverable).toBe(false);
    expect(quote.message).toMatch(/cannot be delivered to Chattogram: Stoneware Mug Set of 4/);

    const [orders, reservations, before] = [await ordersCount(), await db.stockReservation.count(), await balanceOf(mug.id)];
    await expect(placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address("chattogram"), paymentMethod: "COD", idempotencyKey: key() })).rejects.toMatchObject({
      fieldErrors: { district: "Some items cannot be delivered here" },
    });
    expect(await ordersCount()).toBe(orders);
    expect(await db.stockReservation.count()).toBe(reservations);
    expect((await balanceOf(mug.id))!.reserved).toBe(before!.reserved);

    expect((await quoteCheckout(businessId, cart.token, "dhaka")).deliverable).toBe(true);
    await expect(placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address("dhaka"), paymentMethod: "COD", idempotencyKey: key() })).resolves.toMatchObject({ existing: false });
    expect(await ordersCount()).toBe(orders + 1);
  });

  it("refuses manual orders to blocked districts, including districts blocked by a category", async () => {
    const orders = await ordersCount();
    await expect(manualOrder([[(await variantOf(MUG)).id, 1]], "chattogram")).rejects.toMatchObject({ fieldErrors: { district: "Some items cannot be delivered here" } });
    await expect(manualOrder([[(await variantOf(EARBUDS)).id, 1]], "sylhet")).rejects.toThrow(/cannot be delivered to Sylhet: Wireless Earbuds Pro/);
    expect(await ordersCount()).toBe(orders);
    // Non-returnable and compliance tags never block delivery.
    await expect(manualOrder([[(await variantOf(SERUM)).id, 1]], "chattogram")).resolves.toMatchObject({ existing: false });
    expect(await ordersCount()).toBe(orders + 1);
  });

  it("refuses to convert a wholesale quote for a blocked district and leaves the quote and credit untouched", async () => {
    const { quoteId, accountId } = shared;
    await moveQuote(owner, quoteId, { to: "SENT", validUntil: addDateKeyDays(businessDateKey(), 7) });
    await moveQuote(owner, quoteId, { to: "ACCEPTED" });
    const deliverTo = { paymentMethod: "CREDIT", recipientName: "Dealer Shop", phone: "", upazila: "Kotwali", area: "", addressLine: "Shop 4, New Market", deliveryFee: "0", note: "" };

    await expect(convertQuote(owner, quoteId, { ...deliverTo, district: "chattogram" })).rejects.toMatchObject({ fieldErrors: { district: "Some items cannot be delivered here" } });
    expect(await db.quote.findUniqueOrThrow({ where: { id: quoteId } })).toMatchObject({ status: "ACCEPTED", orderId: null });
    expect(await db.order.count({ where: { businessId, source: "WHOLESALE" } })).toBe(0);
    expect(await db.creditLedgerEntry.count({ where: { accountId } })).toBe(0);
    expect((await db.wholesaleAccount.findUniqueOrThrow({ where: { id: accountId } })).balanceMinor).toBe(0n);

    const order = await convertQuote(owner, quoteId, { ...deliverTo, district: "dhaka" });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ source: "WHOLESALE", status: "CONFIRMED" });
    expect((await db.quote.findUniqueOrThrow({ where: { id: quoteId } })).status).toBe("CONVERTED");
  });

  it("refuses customer returns of non-returnable items, while staff can still open one", async () => {
    const buyer = await customerUser("Nasrin Akter");
    const [serum, mug] = await Promise.all([variantOf(SERUM), variantOf(MUG)]);
    const order = await websiteOrder([[serum.id, 1], [mug.id, 1]], { userId: buyer.id });
    await shipAndDeliver(order.id);
    const serumItem = order.items.find((i) => i.variantId === serum.id)!;
    const mugItem = order.items.find((i) => i.variantId === mug.id)!;
    const request = (lines: { orderItemId: string; quantity: number }[]) => ({ reason: "Changed my mind", note: "", lines });

    const refused = await requestReturnAsCustomer(businessId, buyer.id, order.number, request([{ orderItemId: serumItem.id, quantity: 1 }, { orderItemId: mugItem.id, quantity: 1 }])).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ValidationError);
    // Only the non-returnable line is named.
    expect((refused as ValidationError).fieldErrors).toEqual({ [`qty.${serumItem.id}`]: "Cannot be returned" });
    expect(await db.returnRequest.count({ where: { orderId: order.id } })).toBe(0);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("DELIVERED");

    await requestReturnAsCustomer(businessId, buyer.id, order.number, request([{ orderItemId: mugItem.id, quantity: 1 }]));
    expect(await db.returnRequest.count({ where: { orderId: order.id, requestedBy: "CUSTOMER" } })).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("RETURN_REQUESTED");

    const second = await websiteOrder([[serum.id, 1]], { userId: buyer.id });
    await shipAndDeliver(second.id);
    await expect(requestReturnAsCustomer(businessId, buyer.id, second.number, request([{ orderItemId: second.items[0]!.id, quantity: 1 }]))).rejects.toBeInstanceOf(ValidationError);
    await createReturn(owner, second.id, { reason: "Wrong item delivered", lines: [{ orderItemId: second.items[0]!.id, quantity: 1 }] });
    expect(await db.returnRequest.count({ where: { orderId: second.id, requestedBy: "STAFF" } })).toBe(1);
  });

  it("applies a component's category rules to the bundle everywhere: product page, checkout, manual orders, returns", async () => {
    // The Skincare Gift Set (category "home", no rules of its own) holds serum and cleanser: skincare → beauty.
    const set = await db.productVariant.findFirstOrThrow({ where: { businessId, sku: "SET-SKIN" }, select: { id: true, productId: true } });
    for (const sku of [SERUM, CLEANSER]) await adjustStock(owner, { variantId: (await variantOf(sku)).id, quantity: 10, reason: "FOUND" });
    await saveCategoryRestriction(owner, catalog.categoryIds.skincare!, { blockedDistricts: ["sylhet"], note: "Liquids are not carried to Sylhet." });
    try {
      expect((await getProductRestrictions(businessId, [set.productId])).get(set.productId)).toEqual({ blockedDistricts: ["sylhet"], nonReturnable: true, complianceTags: ["Cosmetic"] });
      // The shopper is told on the bundle's own page, not only refused later.
      expect(await getProductNotice(set.productId)).toEqual({ nonReturnable: true, blockedDistrictNames: ["Sylhet"], note: "Liquids are not carried to Sylhet." });

      const orders = await ordersCount();
      const cart = await getOrCreateCart(businessId, null, null);
      await setCartQuantity(businessId, cart.id, set.id, 1, "set");
      const quote = await quoteCheckout(businessId, cart.token, "sylhet");
      expect(quote.deliverable).toBe(false);
      expect(quote.message).toMatch(/cannot be delivered to Sylhet: Skincare Gift Set/);
      await expect(placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address("sylhet"), paymentMethod: "COD", idempotencyKey: key() })).rejects.toMatchObject({ fieldErrors: { district: "Some items cannot be delivered here" } });
      await expect(manualOrder([[set.id, 1]], "sylhet")).rejects.toMatchObject({ fieldErrors: { district: "Some items cannot be delivered here" } });
      expect(await ordersCount()).toBe(orders);

      // Delivered elsewhere, the bundle cannot be returned by the customer: a component is non-returnable.
      const buyer = await customerUser("Farhana Islam");
      const order = await websiteOrder([[set.id, 1]], { userId: buyer.id, district: "dhaka" });
      await shipAndDeliver(order.id);
      const refused = await requestReturnAsCustomer(businessId, buyer.id, order.number, { reason: "Changed my mind", note: "", lines: [{ orderItemId: order.items[0]!.id, quantity: 1 }] }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ValidationError);
      expect((refused as ValidationError).fieldErrors).toEqual({ [`qty.${order.items[0]!.id}`]: "Cannot be returned" });
      expect(await db.returnRequest.count({ where: { orderId: order.id } })).toBe(0);
    } finally {
      await saveCategoryRestriction(owner, catalog.categoryIds.skincare!, {});
    }
  });
});
