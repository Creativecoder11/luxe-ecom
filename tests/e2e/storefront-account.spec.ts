/**
 * Customer account and public storefront screens that had never run in a browser: address book, order
 * list/detail/timeline, cancelling before confirmation, a return within the window, support requests,
 * offer preferences, /track-order, content pages, /contact, /shipping-returns and /compare (module off),
 * plus basic accessibility checks at 360 px (one h1, labelled fields, image alt, no horizontal scroll,
 * visible keyboard focus on the main action).
 *
 * Needs the E2E database (E2E_DATABASE_URL, a separate `*_e2e` database prepared by
 * scripts/prepare-e2e-db.ts) like every other spec here. NOT run yet: written and type-checked only.
 *
 * Every test sends its own X-Forwarded-For address. src/lib/request.ts takes the client IP from the first
 * X-Forwarded-For hop and Next keeps a header the client sent, so this keeps the per-IP limits (register
 * 10/h, contact 5/h, track-order 15/15 min, checkout 20/10 min) from leaking between tests and projects.
 */
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { formAlert, OWNER_STATE, uniqueEmail } from "./helpers";

// ---------- helpers ----------

/** A valid, unique-enough Bangladeshi mobile number. */
function mobile() {
  return `017${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}

/** A random private address, so rate-limit buckets are per test. */
function randomIp() {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return `10.${octet()}.${octet()}.${octet()}`;
}

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomIp() });
});

async function newCustomerPage(browser: Browser) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  return context.newPage();
}

interface Customer {
  name: string;
  email: string;
  phone: string;
}

/** Registers a fresh customer through the UI and lands on `next`. */
async function registerCustomer(page: Page, name: string, next: string): Promise<Customer> {
  const customer = { name, email: uniqueEmail("acct"), phone: mobile() };
  await page.goto(`/register?next=${next}`);
  await page.getByRole("textbox", { name: "Full name", exact: true }).fill(customer.name);
  await page.getByRole("textbox", { name: "Mobile number", exact: true }).fill(customer.phone);
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(customer.email);
  await page.getByRole("textbox", { name: "Password", exact: true }).fill("account-password-1");
  await page.getByRole("textbox", { name: "Confirm password", exact: true }).fill("account-password-1");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(new RegExp(`${next.replace(/[.?*+^$[\]\\(){}|-]/g, "\\$&")}$`));
  return customer;
}

/** Adds the stoneware mug set (no batch/serial tracking, so it ships without picks) to the cart. */
async function addMugToCart(page: Page) {
  await page.goto("/products/stoneware-mug-set-of-4");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByText("Added to your cart.").first()).toBeVisible();
}

async function readOrderNumber(page: Page) {
  await expect(page).toHaveURL(/\/checkout\/success\//);
  await expect(page.getByRole("heading", { name: "Thank you, your order is placed" })).toBeVisible();
  return (await page.locator("text=/ORD-\\d{6}-\\d{4}/").first().textContent())!.match(/ORD-\d{6}-\d{4}/)![0];
}

/** Signed-in checkout: name and mobile come from the profile. Returns the order number. */
async function placeOrderSignedIn(page: Page) {
  await addMugToCart(page);
  await page.goto("/checkout");
  await page.getByRole("combobox", { name: "District" }).selectOption("dhaka");
  await page.getByRole("textbox", { name: "Upazila / thana" }).fill("Dhanmondi");
  await page.getByRole("textbox", { name: "House, road and landmark" }).fill("Road 27, House 5");
  await page.getByRole("button", { name: "Place order" }).click();
  return readOrderNumber(page);
}

/** Guest checkout with a known phone. Returns the order number. */
async function placeGuestOrder(page: Page, phone: string) {
  await addMugToCart(page);
  await page.goto("/checkout");
  await page.getByRole("textbox", { name: "Full name", exact: true }).fill("Track Tester");
  await page.getByRole("textbox", { name: "Mobile number" }).fill(phone);
  await page.getByRole("combobox", { name: "District" }).selectOption("dhaka");
  await page.getByRole("textbox", { name: "Upazila / thana" }).fill("Mirpur");
  await page.getByRole("textbox", { name: "House, road and landmark" }).fill("House 9, Road 3");
  await page.getByRole("button", { name: "Place order" }).click();
  return readOrderNumber(page);
}

/** The card that holds a heading (headings sit directly inside their Card). */
function cardOf(page: Page, heading: string) {
  return page.getByRole("heading", { name: heading, exact: true }).locator("..");
}

/** Waits for a server action round trip started by `click`. */
async function submitAction(page: Page, click: () => Promise<void>) {
  await Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined), click()]);
}

/** Soft-404 check: these routes call notFound() inside a Suspense boundary (see Suspected defects in the report). */
async function expectNotFound(page: Page) {
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
}

/**
 * Basic accessibility checks without axe: one h1, every visible form field in <main> has an accessible
 * name, every image has an alt attribute, and the page does not scroll sideways.
 */
async function expectBasicA11y(page: Page, label: string) {
  await expect(page.getByRole("heading", { level: 1 }), `${label}: one h1`).toHaveCount(1);
  const fields = page.locator(
    'main :is(input:not([type="hidden"]), select, textarea):not([aria-hidden="true"] *):not([tabindex="-1"])',
  );
  for (const field of await fields.all()) {
    if (!(await field.isVisible())) continue;
    await expect(field, `${label}: field ${await field.getAttribute("name")} is labelled`).toHaveAccessibleName(/\S/);
  }
  const missingAlt = await page.evaluate(() => Array.from(document.images).filter((img) => !img.hasAttribute("alt")).map((img) => img.currentSrc || img.src));
  expect(missingAlt, `${label}: images without alt`).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${label}: no horizontal overflow`).toBe(true);
  // The storefront <main> clips sideways overflow (overflow-x-clip), so the page width alone cannot see content cut
  // off inside it. Also look for elements that stick out of the viewport with no scroll or clip container of
  // their own between them and <main> (a wide table inside an overflow-x-auto wrapper is fine).
  const cutOff = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const main = document.querySelector("main");
    if (!main) return [];
    const contained = (el: Element) => {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") return true;
      return false;
    };
    return Array.from(main.querySelectorAll("*"))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        // aria-hidden: the contact form's honeypot is placed off screen on purpose.
        return r.width > 0 && r.height > 0 && (r.right > width + 1 || r.left < -1) && !el.closest('[aria-hidden="true"]') && !contained(el);
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className).slice(0, 60)}`);
  });
  expect(cutOff, `${label}: nothing in <main> wider than the viewport`).toEqual([]);
}

/** Tabs from `from` to `target` and checks the browser shows a focus indicator on it. */
async function expectKeyboardFocusRing(page: Page, from: Locator, target: Locator, label: string) {
  await from.focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(target, `${label}: main action reachable by Tab`).toBeFocused();
  const ring = await target.evaluate((el) => {
    const s = getComputedStyle(el);
    const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
    return { focusVisible: el.matches(":focus-visible"), indicator: outline || s.boxShadow !== "none" };
  });
  expect(ring, `${label}: focus is visible on the main action`).toEqual({ focusVisible: true, indicator: true });
}

// ---------- address book ----------

test("address book: add, validate, edit, make default and delete; another customer's address is not found", async ({ page, browser }) => {
  const customer = await registerCustomer(page, "Address Tester", "/account/addresses");
  const main = page.getByRole("main");
  await expect(page.getByText("No saved addresses")).toBeVisible();

  await main.getByRole("link", { name: "Add address" }).click();
  await expect(page).toHaveURL(/\/account\/addresses\?add=1$/);
  await expect(page.getByRole("heading", { name: "Add an address" })).toBeVisible();
  // Prefilled from the profile.
  await expect(page.getByRole("textbox", { name: "Recipient's name" })).toHaveValue(customer.name);
  await expect(page.getByRole("textbox", { name: "Mobile number" })).toHaveValue(customer.phone);

  // Validation: the form is noValidate, so the server answers with field errors.
  await page.getByRole("textbox", { name: "Label" }).fill("Home");
  await page.getByRole("combobox", { name: "District" }).selectOption("dhaka");
  await page.getByRole("textbox", { name: "Upazila / thana" }).fill("Dhanmondi");
  await page.getByRole("textbox", { name: "House, road and landmark" }).fill("12");
  await page.getByRole("textbox", { name: "Postcode" }).fill("12");
  await page.getByRole("button", { name: "Add address" }).click();
  await expect(formAlert(page)).toContainText("Please correct the highlighted fields.");
  await expect(page.getByText("Enter the house, road and area")).toBeVisible();
  await expect(page.getByText("Enter a 4-digit postcode")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "House, road and landmark" })).toHaveAttribute("aria-invalid", "true");
  // Typed values survive the failed submit.
  await expect(page.getByRole("textbox", { name: "Label" })).toHaveValue("Home");

  await page.getByRole("textbox", { name: "House, road and landmark" }).fill("House 5, Road 27");
  await page.getByRole("textbox", { name: "Postcode" }).fill("1209");
  await page.getByRole("button", { name: "Add address" }).click();
  await expect(page).toHaveURL(/\/account\/addresses\?saved=1$/);
  await expect(page.getByText("Address saved.")).toBeVisible();

  const card = (label: string) => main.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
  // The first address becomes the default on its own.
  await expect(card("Home").getByText("Default", { exact: true })).toBeVisible();
  await expect(card("Home")).toContainText("Dhanmondi, Dhaka 1209");

  // A second address, not default.
  await main.getByRole("link", { name: "Add address" }).click();
  await page.getByRole("textbox", { name: "Label" }).fill("Office");
  await page.getByRole("combobox", { name: "District" }).selectOption("chattogram");
  await page.getByRole("textbox", { name: "Upazila / thana" }).fill("Kotwali");
  await page.getByRole("textbox", { name: "House, road and landmark" }).fill("Level 4, CDA Avenue");
  await expect(page.getByRole("checkbox", { name: "Use as my default address" })).not.toBeChecked();
  await page.getByRole("button", { name: "Add address" }).click();
  await expect(page.getByText("Address saved.")).toBeVisible();
  await expect(card("Office")).toContainText("Kotwali, Chattogram");
  await expect(card("Office").getByText("Default", { exact: true })).toHaveCount(0);

  // Make default moves the badge.
  await card("Office").getByRole("button", { name: "Make default" }).click();
  await expect(card("Office").getByText("Default", { exact: true })).toBeVisible();
  await expect(card("Home").getByText("Default", { exact: true })).toHaveCount(0);
  await expect(card("Office").getByRole("button", { name: "Make default" })).toHaveCount(0);

  // Edit.
  const editHref = await card("Office").getByRole("link", { name: "Edit" }).getAttribute("href");
  expect(editHref).toMatch(/^\/account\/addresses\?edit=[^&]+$/);
  await card("Office").getByRole("link", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { name: "Edit address" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Label" })).toHaveValue("Office");
  // The default address has no "use as default" checkbox.
  await expect(page.getByRole("checkbox", { name: "Use as my default address" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Upazila / thana" }).fill("Panchlaish");
  await page.getByRole("button", { name: "Save address" }).click();
  await expect(page.getByText("Address saved.")).toBeVisible();
  await expect(card("Office")).toContainText("Panchlaish, Chattogram");

  // Delete asks first; "Keep address" backs out.
  await card("Home").getByRole("button", { name: "Delete…" }).click();
  await expect(card("Home").getByText("Delete this address? Past orders are not affected.")).toBeVisible();
  await card("Home").getByRole("button", { name: "Keep address" }).click();
  await expect(card("Home").getByRole("button", { name: "Delete…" })).toBeVisible();
  await card("Home").getByRole("button", { name: "Delete…" }).click();
  await card("Home").getByRole("button", { name: "Delete address" }).click();
  await expect(card("Home")).toHaveCount(0);
  await expect(card("Office").getByText("Default", { exact: true })).toBeVisible();

  // Another customer cannot open (or even see) this address by id.
  const other = await newCustomerPage(browser);
  await registerCustomer(other, "Other Customer", "/account/addresses");
  await other.goto(editHref!);
  await expectNotFound(other);
  await expect(other.getByRole("heading", { name: "Edit address" })).toHaveCount(0);
  await expect(other.getByText("CDA Avenue")).toHaveCount(0);
  await other.context().close();
});

// ---------- orders ----------

test("orders: list, detail and timeline; cancel before confirmation; offer preferences; another customer gets not found", async ({ page, browser }) => {
  await registerCustomer(page, "Cancel Tester", "/products/stoneware-mug-set-of-4");

  // Before any order there is no customer record, so offer preferences are not offered yet.
  await page.goto("/account/profile");
  await expect(page.getByText("You can choose how we contact you with offers after your first order.")).toBeVisible();

  const number = await placeOrderSignedIn(page);

  await page.goto("/account/orders");
  await expect(page.getByRole("heading", { name: "My orders" })).toBeVisible();
  const row = page.getByRole("main").getByRole("listitem").filter({ has: page.getByRole("link", { name: number }) });
  await expect(row).toContainText("1 item(s)");
  await expect(row).toContainText("Awaiting confirmation");
  await row.getByRole("link", { name: number }).click();

  await expect(page).toHaveURL(new RegExp(`/account/orders/${number}$`));
  await expect(page.getByRole("heading", { name: number })).toBeVisible();
  await expect(page.getByText("Stoneware Mug Set of 4")).toBeVisible();
  await expect(cardOf(page, "Delivery")).toContainText("Cancel Tester");
  await expect(cardOf(page, "Delivery")).toContainText("Dhanmondi, Dhaka");
  await expect(cardOf(page, "Payment")).toContainText("Cash on Delivery · not yet paid");
  const progress = cardOf(page, "Progress").getByRole("listitem");
  await expect(progress).toHaveCount(1);
  await expect(progress.first()).toContainText("Awaiting confirmation");

  // Cancel before confirmation; "Keep order" backs out first.
  await page.getByRole("button", { name: "Cancel order" }).click();
  await page.getByRole("button", { name: "Keep order" }).click();
  await page.getByRole("button", { name: "Cancel order" }).click();
  await page.getByRole("textbox", { name: "Why are you cancelling? (optional)" }).fill("Ordered by mistake");
  await page.getByRole("button", { name: "Yes, cancel this order" }).click();
  await expect(progress).toHaveCount(2);
  await expect(progress.last()).toContainText("Cancelled");
  await expect(page.getByRole("main").getByText("Cancelled", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  await expect(cardOf(page, "Progress").getByRole("listitem").last()).toContainText("Cancelled");

  // The first order created the customer record: offer preferences are now available, off by default.
  await page.goto("/account/profile");
  const sms = page.getByRole("checkbox", { name: "Send me offers by SMS" });
  const email = page.getByRole("checkbox", { name: "Send me offers by email" });
  await expect(sms).not.toBeChecked();
  await expect(email).not.toBeChecked();
  await sms.check();
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Preferences saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Send me offers by SMS" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Send me offers by email" })).not.toBeChecked();

  // Someone else's order number is simply not found.
  const other = await newCustomerPage(browser);
  await registerCustomer(other, "Nosy Customer", "/account/orders");
  await expect(other.getByText("No orders yet")).toBeVisible();
  await other.goto(`/account/orders/${number}`);
  await expectNotFound(other);
  await expect(other.getByText("Stoneware Mug Set of 4")).toHaveCount(0);
  await other.context().close();
});

test("a delivered order can be returned within the window; the timeline shows every step", async ({ page, browser }) => {
  test.slow(); // Drives the order through staff confirmation, packing, booking and delivery.
  await registerCustomer(page, "Return Tester", "/products/stoneware-mug-set-of-4");
  const number = await placeOrderSignedIn(page);

  // Staff move the order to Delivered through the order page (the E2E seed has no delivered order).
  const admin = await (await browser.newContext({ storageState: OWNER_STATE })).newPage();
  await admin.goto(`/admin/orders?q=${number}`);
  // exact: each row also has an "Open order <number>" icon link.
  await admin.getByRole("link", { name: number, exact: true }).click();
  await expect(admin).toHaveURL(/\/admin\/orders\/[^/?]+$/);
  for (const [click, next] of [["Mark confirmed", "Mark processing"], ["Mark processing", "Mark packed"]] as const) {
    await admin.getByRole("button", { name: click, exact: true }).click();
    await expect(admin.getByRole("button", { name: next, exact: true })).toBeVisible();
  }
  await admin.getByRole("button", { name: "Mark packed", exact: true }).click();
  await admin.getByRole("combobox", { name: "Courier" }).selectOption({ label: "Own rider / other" });
  await admin.getByRole("textbox", { name: "Tracking code" }).fill(`E2E-${Date.now()}`);
  await admin.getByRole("button", { name: "Book and ship" }).click();
  await expect(admin.getByText("Shipment booked. The order is now shipped.")).toBeVisible();
  await admin.getByRole("button", { name: "Mark delivered", exact: true }).click();
  await expect(admin.getByText("Delivered", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await admin.context().close();

  await page.goto(`/account/orders/${number}`);
  const steps = cardOf(page, "Progress").getByRole("listitem");
  for (const step of ["Awaiting confirmation", "Confirmed", "Processing", "Packed", "Shipped", "Delivered"]) {
    await expect(steps.filter({ hasText: new RegExp(`^${step}`) }).first(), step).toBeVisible();
  }
  await expect(cardOf(page, "Courier")).toContainText("Own rider / other");
  await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  await expect(page.getByText(/^Possible until /)).toBeVisible();

  await page.getByRole("button", { name: "Request a return" }).click();
  // Reason is required.
  await page.getByRole("button", { name: "Send return request" }).click();
  await expect(page.getByText("Tell us why")).toBeVisible();
  await page.getByRole("combobox", { name: "Qty" }).selectOption("1");
  await page.getByRole("combobox", { name: "Reason" }).selectOption("Damaged on arrival");
  await page.getByRole("textbox", { name: "Anything else we should know?" }).fill("One mug arrived chipped.");
  await submitAction(page, () => page.getByRole("button", { name: "Send return request" }).click());

  // The units are now held by the open return, so the order offers no second return. The action refreshes the
  // page, and with nothing left to return the whole "Need to change something?" card (and the form's success
  // message) is no longer rendered, so the message is not asserted; the return itself is checked on My returns.
  await page.reload();
  // The order page itself loaded (the h1 is the account layout's, present even on an error).
  await expect(cardOf(page, "Progress")).toBeVisible();
  await expect(page.getByRole("button", { name: "Request a return" })).toHaveCount(0);
  await page.goto("/account/returns");
  await expect(page.getByRole("heading", { name: "My returns" })).toBeVisible();
  const ret = page.getByRole("main").getByRole("listitem").filter({ has: page.getByRole("link", { name: number }) });
  await expect(ret).toContainText("1 item(s)");
  await expect(ret).toContainText("Damaged on arrival");
});

// ---------- support ----------

test("support request: validation, sent confirmation, reply and list", async ({ page }) => {
  await registerCustomer(page, "Support Tester", "/account/support");
  await expect(page.getByRole("heading", { name: "Support", exact: true })).toBeVisible();
  await expect(page.getByText("No requests yet")).toBeVisible();
  // Without orders the request defaults to "Other" and "Not about an order".
  await expect(page.getByRole("combobox", { name: "About" })).toHaveValue("OTHER");
  await expect(page.getByRole("combobox", { name: "Order" })).toHaveValue("");

  await page.getByRole("textbox", { name: "Subject" }).fill("Hi");
  await page.getByRole("textbox", { name: "How can we help?" }).fill("Help");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(formAlert(page)).toContainText("Please correct the highlighted fields.");
  await expect(page.getByText("Enter a subject")).toBeVisible();
  await expect(page.getByText("Tell us a little more (at least 10 characters)")).toBeVisible();

  const subject = `Delivery question ${Date.now()}`;
  await page.getByRole("textbox", { name: "Subject" }).fill(subject);
  await page.getByRole("combobox", { name: "About" }).selectOption("DELIVERY");
  await page.getByRole("textbox", { name: "How can we help?" }).fill("Do you deliver to Sylhet on Fridays?");
  await page.getByRole("button", { name: "Send request" }).click();

  await expect(page).toHaveURL(/\/account\/support\/[^/?]+\?sent=1$/);
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(page.getByText("Thanks. We received your request and will reply here.")).toBeVisible();
  await expect(page.getByText("Do you deliver to Sylhet on Fridays?")).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Delivery");

  await page.getByRole("textbox", { name: "Your message" }).fill("Also, is cash on delivery available there?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Message sent.")).toBeVisible();
  await expect(page.getByText("Also, is cash on delivery available there?")).toBeVisible();

  await page.goto("/account/support");
  await expect(page.getByRole("link", { name: subject })).toBeVisible();
});

// ---------- track order ----------

test("track order: number and phone show the timeline; wrong answers are rate limited per address", async ({ page, browser }) => {
  const phone = mobile();
  const number = await placeGuestOrder(page, phone);

  await page.goto("/track-order");
  await expect(page.getByRole("heading", { name: "Track your order", level: 1 })).toBeVisible();
  const numberField = page.getByRole("textbox", { name: "Order number" });
  const phoneField = page.getByRole("textbox", { name: "Phone number" });
  const submit = page.getByRole("button", { name: "Track order" });

  // Empty fields fail validation (and do not count towards the limit).
  await submit.click();
  await expect(page.getByText("Enter the order number", { exact: true })).toBeVisible();
  await expect(page.getByText("Enter the phone number used for the order")).toBeVisible();

  // Lower case and spaces in the number are accepted.
  await numberField.fill(` ${number.toLowerCase()} `);
  await phoneField.fill(phone);
  await submit.click();
  await expect(page.getByRole("heading", { name: number, level: 2 })).toBeVisible();
  await expect(page.getByText("Status: Awaiting confirmation")).toBeVisible();
  await expect(page.locator("[aria-live=polite]").getByRole("listitem").first()).toContainText("Awaiting confirmation");

  // A wrong phone reveals nothing, not even whether the number exists.
  await numberField.fill(number);
  await phoneField.fill(mobile());
  await submit.click();
  await expect(formAlert(page)).toHaveText("We could not find an order with that number and phone. Check both and try again.");
  await expect(page.getByRole("heading", { name: number, level: 2 })).toHaveCount(0);

  // Keep guessing until the per-IP limit (15 per 15 minutes) refuses further attempts.
  let limited = false;
  for (let attempt = 0; attempt < 20 && !limited; attempt++) {
    await numberField.fill(number);
    await phoneField.fill(mobile());
    await submitAction(page, () => submit.click());
    await expect(formAlert(page)).toHaveText(/could not find an order|Too many attempts/);
    limited = ((await formAlert(page).textContent()) ?? "").includes("Too many attempts");
  }
  expect(limited, "wrong answers are rate limited").toBe(true);

  // Once limited, even the right answer is refused from this address...
  await numberField.fill(number);
  await phoneField.fill(phone);
  await submitAction(page, () => submit.click());
  await expect(formAlert(page)).toHaveText("Too many attempts. Please wait a moment and try again.");
  await expect(page.getByRole("heading", { name: number, level: 2 })).toHaveCount(0);

  // ...but another address is not affected.
  const other = await newCustomerPage(browser);
  await other.goto("/track-order");
  await other.getByRole("textbox", { name: "Order number" }).fill(number);
  await other.getByRole("textbox", { name: "Phone number" }).fill(phone);
  await other.getByRole("button", { name: "Track order" }).click();
  await expect(other.getByRole("heading", { name: number, level: 2 })).toBeVisible();
  await other.context().close();
});

// ---------- content pages ----------

test("content pages: a draft is not public, a published page renders with its headings and footer link", async ({ page, browser }) => {
  const stamp = Date.now();
  const title = `E2E Delivery Promise ${stamp}`;
  const slug = `e2e-delivery-promise-${stamp}`;

  const admin = await (await browser.newContext({ storageState: OWNER_STATE })).newPage();
  await admin.goto("/admin/content/pages/new");
  await admin.getByRole("textbox", { name: "Title", exact: true }).fill(title); // not "SEO title"
  await admin.getByRole("textbox", { name: "URL slug" }).fill(slug);
  await admin.getByRole("textbox", { name: "Text" }).fill("## How we pack\n\nEvery order leaves within **one working day**.\n\n- Sealed boxes\n- Fragile items wrapped\n\n[Contact us](/contact)");
  await admin.getByRole("checkbox", { name: "Link this page in the store footer" }).check();
  await admin.getByRole("button", { name: "Create draft" }).click();
  await expect(admin).toHaveURL(/\/admin\/content\/pages\/[^/?]+\?created=1$/);
  await expect(admin.getByText("Draft created.")).toBeVisible();

  await page.goto(`/pages/${slug}`);
  await expectNotFound(page);

  await admin.getByRole("button", { name: "Publish page" }).click();
  await expect(admin.getByText("Published: the page is now on the store.")).toBeVisible();
  await admin.context().close();

  await page.goto(`/pages/${slug}`);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How we pack", level: 2 })).toBeVisible();
  await expect(page.getByRole("main").getByText("Sealed boxes")).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Contact us" })).toHaveAttribute("href", "/contact");
  await expect(page.getByRole("contentinfo").getByRole("link", { name: title })).toHaveAttribute("href", `/pages/${slug}`);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  await expectBasicA11y(page, `/pages/${slug}`);

  await page.goto("/pages/definitely-not-a-page");
  await expectNotFound(page);
});

// ---------- contact ----------

test("contact form: validation messages, then a reference number on success", async ({ page }) => {
  await page.goto("/contact");
  await expect(page.getByRole("heading", { name: "Contact us", level: 1 })).toBeVisible();
  const submit = page.getByRole("button", { name: "Send message" });

  // Empty form: required fields. (The phone-or-email rule runs once the basic fields are valid.)
  await submit.click();
  await expect(formAlert(page)).toContainText("Please correct the highlighted fields.");
  await expect(page.getByText("Enter your name")).toBeVisible();
  await expect(page.getByText("Enter a subject")).toBeVisible();
  await expect(page.getByText("Tell us a little more (at least 10 characters)")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");

  await page.getByRole("textbox", { name: "Name" }).fill("Contact Tester");
  await page.getByRole("textbox", { name: "Subject" }).fill("Bulk order");
  await page.getByRole("textbox", { name: "Message" }).fill("Can I order 40 mug sets for an office event?");
  await submit.click();
  await expect(page.getByText("Enter a phone number or an email address")).toBeVisible();
  // Typed values survive the failed submit.
  await expect(page.getByRole("textbox", { name: "Subject" })).toHaveValue("Bulk order");

  await page.getByRole("textbox", { name: "Phone" }).fill("12345");
  await submit.click();
  await expect(page.getByText("Enter a valid Bangladesh mobile number, e.g. 01712345678")).toBeVisible();

  await page.getByRole("textbox", { name: "Phone" }).fill("");
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(uniqueEmail("contact")); // not the footer's "Email address"
  await page.getByRole("combobox", { name: "About" }).selectOption("PRODUCT");
  await submit.click();
  const sent = page.getByRole("status").filter({ hasText: "Your message was sent" });
  await expect(sent).toBeVisible();
  await expect(sent).toContainText("Your reference is");
  await expect(sent).toContainText("Our team will contact you with the details you gave.");
  await expect(submit).toHaveCount(0);
});

// ---------- shipping & returns, compare ----------

test("shipping and returns page lists delivery and returns sections", async ({ page }) => {
  await page.goto("/shipping-returns");
  await expect(page.getByRole("heading", { name: "Shipping & returns", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Delivery areas and fees" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Returns" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Inside Dhaka (sample)" })).toBeVisible();
});

test("product comparison is not found while the comparison module is off", async ({ page }) => {
  for (const path of ["/compare", "/compare?items=wireless-earbuds-pro,fitness-smart-band"]) {
    await page.goto(path);
    await expectNotFound(page);
    await expect(page.getByRole("table"), path).toHaveCount(0);
  }
  // No way into it from a product page either.
  await page.goto("/products/wireless-earbuds-pro");
  // The product page itself rendered, so the missing button is not just a missing page.
  await expect(page.getByRole("button", { name: /^(Add to cart|Out of stock)$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /to compare$/ })).toHaveCount(0);
});

test("product comparison with the module on", async () => {
  test.skip(
    true,
    'The E2E seed (prisma/seed.ts, run by scripts/prepare-e2e-db.ts) leaves every optional module off, and no seed/fixture path enables "comparison". Enabling it from the admin UI would change shared state for parallel tests (the 404 test above). Needs a seeded comparison-enabled business or an isolated database.',
  );
});

// ---------- accessibility at 360 px ----------

test.describe("accessibility at 360 px", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("public pages: one h1, labelled fields, image alt, no sideways scroll, visible focus on the main action", async ({ page }) => {
    await page.goto("/track-order");
    await expectBasicA11y(page, "/track-order");
    await expectKeyboardFocusRing(page, page.getByRole("textbox", { name: "Phone number" }), page.getByRole("button", { name: "Track order" }), "/track-order");

    await page.goto("/contact");
    await expectBasicA11y(page, "/contact");
    await expectKeyboardFocusRing(page, page.getByRole("textbox", { name: "Message" }), page.getByRole("button", { name: "Send message" }), "/contact");

    await page.goto("/shipping-returns");
    await expectBasicA11y(page, "/shipping-returns");
  });

  test("account pages: one h1, labelled fields, image alt, no sideways scroll, visible focus on the main action", async ({ page }) => {
    await registerCustomer(page, "Narrow Tester", "/account/addresses");
    await expectBasicA11y(page, "/account/addresses (empty)");

    await page.goto("/account/addresses?add=1");
    await expectBasicA11y(page, "/account/addresses?add=1");
    await expectKeyboardFocusRing(page, page.getByRole("textbox", { name: "Postcode" }), page.getByRole("button", { name: "Add address" }), "/account/addresses?add=1");

    await page.goto("/account/support");
    await expectBasicA11y(page, "/account/support");
    await expectKeyboardFocusRing(page, page.getByRole("textbox", { name: "How can we help?" }), page.getByRole("button", { name: "Send request" }), "/account/support");

    for (const path of ["/account/orders", "/account/returns", "/account/profile"]) {
      await page.goto(path);
      await expectBasicA11y(page, path);
    }
  });
});
