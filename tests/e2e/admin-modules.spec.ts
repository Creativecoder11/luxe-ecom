/**
 * Admin screens that had never run in a browser (UNBLOCKING_PLAN group C): searching the order list, a bulk
 * status change, the printable packing slip (P7.4), integration settings with their manual fallback (P16.2),
 * the responsive admin at 360 px with basic accessibility checks (P16.1, P6.9) and the Core Web Vitals endpoint
 * (P17.10).
 *
 * Needs the E2E database (E2E_DATABASE_URL, a separate `*_e2e` database prepared by scripts/prepare-e2e-db.ts)
 * like every other spec here. NOT run yet: written and type-checked only. Every optional module is off and no
 * provider is configured in that database, so nothing here calls an outside service.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { OWNER_STATE } from "./helpers";

function mobile() {
  return `017${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}

/** A random private address, so the per-IP checkout limit is per test (see storefront-account.spec.ts). */
function randomIp() {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return `10.${octet()}.${octet()}.${octet()}`;
}

/** A guest buys the stoneware mug set with Cash on Delivery in a separate context. Returns the order number. */
async function guestOrder(page: Page): Promise<string> {
  const context = await page.context().browser()!.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  try {
    const shop = await context.newPage();
    await shop.goto("/products/stoneware-mug-set-of-4");
    await shop.getByRole("button", { name: "Add to cart" }).click();
    await expect(shop.getByText("Added to your cart.").first()).toBeVisible();
    await shop.goto("/checkout");
    await shop.getByRole("textbox", { name: "Full name", exact: true }).fill("Packing Tester");
    await shop.getByRole("textbox", { name: "Mobile number" }).fill(mobile());
    await shop.getByRole("combobox", { name: "District" }).selectOption("dhaka");
    await shop.getByRole("textbox", { name: "Upazila / thana" }).fill("Dhanmondi");
    await shop.getByRole("textbox", { name: "House, road and landmark" }).fill("Road 27, House 5");
    await shop.getByRole("button", { name: "Place order" }).click();
    await expect(shop).toHaveURL(/\/checkout\/success\//);
    const text = await shop.locator("text=/ORD-\\d{6}-\\d{4}/").first().textContent();
    const number = text?.match(/ORD-\d{6}-\d{4}/)?.[0];
    expect(number, "order number on the success page").toBeTruthy();
    return number!;
  } finally {
    await context.close();
  }
}

/** One h1, every visible field in <main> has an accessible name, every image has alt, no sideways scroll. */
async function expectBasicA11y(page: Page, label: string) {
  await expect(page.getByRole("heading", { level: 1 }), `${label}: one h1`).toHaveCount(1);
  const fields = page.locator('main :is(input:not([type="hidden"]), select, textarea):not([aria-hidden="true"] *):not([tabindex="-1"])');
  for (const field of await fields.all()) {
    if (!(await field.isVisible())) continue;
    await expect(field, `${label}: field ${await field.getAttribute("name")} is labelled`).toHaveAccessibleName(/\S/);
  }
  const missingAlt = await page.evaluate(() => Array.from(document.images).filter((img) => !img.hasAttribute("alt")).map((img) => img.currentSrc || img.src));
  expect(missingAlt, `${label}: images without alt`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${label}: no horizontal overflow`).toBe(true);
}

/** Tabs from `from` to `target` and checks the browser shows a focus indicator on it. */
async function expectKeyboardFocusRing(page: Page, from: Locator, target: Locator, label: string, maxTabs = 6) {
  await from.focus();
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(target, `${label}: reachable by Tab`).toBeFocused();
  const ring = await target.evaluate((el) => {
    const s = getComputedStyle(el);
    const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
    return { focusVisible: el.matches(":focus-visible"), indicator: outline || s.boxShadow !== "none" };
  });
  expect(ring, `${label}: focus is visible`).toEqual({ focusVisible: true, indicator: true });
}

// ---------- Core Web Vitals (P17.10) ----------

test("web vitals: a same-origin report is accepted; malformed, oversized and cross-origin ones are refused", async ({ request, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const vital = { name: "LCP", value: 1234.5, rating: "good", path: "/products/stoneware-mug-set-of-4?ref=x" };
  expect((await request.post("/api/vitals", { data: vital, headers: { origin } })).status()).toBe(204);
  // Unknown metric, extra field (strict schema), not JSON, too large, no Origin, another origin.
  expect((await request.post("/api/vitals", { data: { ...vital, name: "FID" }, headers: { origin } })).status()).toBe(400);
  expect((await request.post("/api/vitals", { data: { ...vital, email: "a@b.c" }, headers: { origin } })).status()).toBe(400);
  expect((await request.post("/api/vitals", { data: "not json", headers: { origin, "content-type": "application/json" } })).status()).toBe(400);
  expect((await request.post("/api/vitals", { data: { ...vital, path: `/${"x".repeat(4000)}` }, headers: { origin } })).status()).toBe(413);
  expect((await request.post("/api/vitals", { data: vital })).status()).toBe(403);
  expect((await request.post("/api/vitals", { data: vital, headers: { origin: "https://example.org" } })).status()).toBe(403);
});

test.describe("signed in as owner", () => {
  test.use({ storageState: OWNER_STATE });

  // ---------- order list search, bulk action, packing slip (P16.1, P7.4) ----------

  test("an order is found by search, confirmed in bulk and its packing slip shows items without prices", async ({ page }) => {
    const number = await guestOrder(page);

    await page.goto("/admin/orders");
    await page.getByRole("textbox", { name: "Search orders" }).fill(number);
    await page.getByRole("textbox", { name: "Search orders" }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`[?&]q=${number}`));
    await expect(page.getByRole("link", { name: number, exact: true })).toBeVisible();
    // The search narrowed the list to this order only.
    await expect(page.getByRole("checkbox", { name: /^Select order / })).toHaveCount(1);

    await page.getByRole("checkbox", { name: `Select order ${number}` }).check();
    await page.getByRole("combobox", { name: "New status for selected orders" }).selectOption("CONFIRMED");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.locator("main").getByRole("alert").filter({ hasText: "1 order(s) updated." })).toBeVisible();

    await page.getByRole("link", { name: number, exact: true }).click();
    await expect(page.getByText("Confirmed").first()).toBeVisible();
    await page.getByRole("link", { name: "Print packing slip" }).click();
    await expect(page).toHaveURL(/\/packing-slip$/);
    await expect(page.getByRole("heading", { name: "Packing slip", level: 1 })).toBeVisible();
    const main = page.getByRole("main");
    await expect(main.getByText(number)).toBeVisible();
    await expect(main.getByText("Packing Tester")).toBeVisible();
    await expect(main.getByRole("columnheader", { name: "SKU" })).toBeVisible();
    await expect(main.getByRole("cell", { name: /Stoneware Mug/i }).first()).toBeVisible();
    // A pick and pack list carries no money.
    await expect(main).not.toContainText("৳");
    await expect(page.getByRole("button", { name: /print/i })).toBeVisible();
  });

  // ---------- integration settings (P16.2) ----------

  test("integration settings show every provider unconnected, with the manual way of working", async ({ page }) => {
    await page.goto("/admin/settings/integrations");
    await expect(page.getByRole("heading", { name: "Integrations", level: 1 })).toBeVisible();
    const table = page.getByRole("main").getByRole("table").first();
    // Nothing is connected in the E2E database (D-055), and each row says what staff do until it is.
    await expect(table.getByText("Connected", { exact: true })).toHaveCount(0);
    await expect(table.getByText("Not connected", { exact: true }).first()).toBeVisible();
    await expect(table.getByText("Book by hand with the courier's tracking code.").first()).toBeVisible();
    await expect(table.getByText("Cash on delivery.").first()).toBeVisible();
    await expect(table.getByText("Enter Facebook orders by hand.")).toBeVisible();
    // Credentials are never shown, only the names of the variables.
    await expect(page.getByRole("main")).not.toContainText(/sk_live|secret=|password=/i);
    await expect(page.getByText("bKash payment notifications")).toBeVisible();
  });

  // ---------- responsive admin and accessibility at 360 px (P16.1, P6.9) ----------

  test.describe("at 360 px", () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test("the navigation drawer opens and closes by keyboard", async ({ page }) => {
      await page.goto("/admin");
      const open = page.getByRole("button", { name: "Open navigation" });
      await expect(open).toBeVisible();
      await open.focus();
      await page.keyboard.press("Enter");
      const close = page.getByRole("button", { name: "Close navigation" });
      await expect(close).toBeVisible();
      await expect(page.getByRole("link", { name: "Orders" }).first()).toBeVisible();
      await close.click();
      await expect(close).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "/admin: no horizontal overflow").toBe(true);
    });

    test("admin pages: one h1, labelled fields, image alt, no sideways scroll, visible focus on the search", async ({ page }) => {
      await page.goto("/admin/orders");
      await expectBasicA11y(page, "/admin/orders");
      // From the menu button through the header and page actions to the order search.
      await expectKeyboardFocusRing(page, page.getByRole("button", { name: "Open navigation" }), page.getByRole("textbox", { name: "Search orders" }), "/admin/orders", 40);

      for (const path of ["/admin", "/admin/catalog/products", "/admin/inventory", "/admin/settings/integrations", "/admin/support/templates", "/admin/audit-logs"]) {
        await page.goto(path);
        await expectBasicA11y(page, path);
      }
    });
  });
});
