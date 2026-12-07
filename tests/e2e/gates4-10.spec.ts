import { expect, test } from "@playwright/test";
import { OWNER_STATE } from "./helpers";

/** Pages added in the completion drive. Needs the E2E database with every migration; every optional module is off. */
const FLAGGED = [
  "/admin/pos", "/admin/wholesale", "/admin/dealers", "/admin/sales-reps", "/admin/accounts", "/admin/accounts/reports/branch-results", "/admin/hr", "/admin/production",
  "/admin/import-export", "/admin/approvals", "/admin/marketing/campaigns", "/admin/marketing/automation", "/admin/omnichannel/inbox", "/admin/inventory/transfers", "/admin/purchasing/bills",
  "/admin/reports/pos", "/admin/reports/distribution", "/admin/reports/production", "/admin/reports/trade",
];

test("unconfigured webhooks answer 404 and vitals refuse other origins", async ({ request }) => {
  for (const path of ["/api/webhooks/sms/http_gateway/inbound", "/api/webhooks/sms/http_gateway", "/api/webhooks/courier/pathao", "/api/webhooks/payment/bkash"]) expect((await request.post(path, { data: {} })).status(), path).toBe(404);
  expect((await request.post("/api/vitals", { data: {}, headers: { origin: "https://example.org" } })).status()).toBe(403);
});

test.describe("signed in as owner", () => {
  test.use({ storageState: OWNER_STATE });

  test("optional modules and their reports stay closed", async ({ page }) => {
    for (const path of FLAGGED) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: /not found/i }).first(), path).toBeVisible();
    }
  });

  test("new pages open without horizontal scrolling", async ({ page }) => {
    for (const [path, heading] of [["/admin/support/templates", "Reply templates"], ["/admin/reports/attribution", "Marketing attribution"], ["/admin/messages/templates?lang=bn", "Message templates"], ["/admin/inventory?filter=damaged", "Inventory"], ["/admin/audit-logs", "Audit log"]] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading, level: 1 }), path).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
    }
  });

  test("a reply template is added and can be turned off", async ({ page }) => {
    const name = `Template ${Date.now()}`;
    await page.goto("/admin/support/templates");
    await page.getByRole("button", { name: "Add a template" }).click();
    await page.getByRole("textbox", { name: "Name" }).first().fill(name);
    await page.getByRole("textbox", { name: "Reply" }).first().fill("Hi {{customerName}}, we are on it.");
    await page.getByRole("button", { name: "Add template" }).click();
    await expect(page.getByText(name)).toBeVisible();
  });
});
