import { beforeEach, describe, expect, it, vi } from "vitest";

/** ARCHITECTURE §1: every privileged write is audited in the transaction that makes it. Real services, in-memory client and storage. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const files = vi.hoisted(() => new Map<string, unknown>());
const fail = vi.hoisted(() => ({ audit: false }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/lib/storage", () => ({ getStorage: () => ({ put: async (k: string, b: unknown) => void files.set(k, b), delete: async (k: string) => void files.delete(k) }) }));
vi.mock("@/lib/image-meta", () => ({ readImageMeta: () => ({ format: "png", mimeType: "image/png", extension: "png", width: 2, height: 3 }) }));
vi.mock("@/lib/image-strip", () => ({ stripImageMetadata: (b: Uint8Array) => b }));
vi.mock("@/modules/audit/service", () => ({
  recordAudit: async (tx: { auditLog: { create: (a: unknown) => Promise<unknown> } }, _actor: unknown, entry: unknown) => {
    if (fail.audit) throw new Error("audit failed");
    await tx.auditLog.create({ data: entry });
  },
}));

import type { StaffActor } from "@/modules/identity/actor";
import { moveMedia } from "@/modules/catalog/media.service";
import { uploadContentImage } from "@/modules/content/content.service";

const as = (...permissions: string[]) => ({ kind: "staff", businessId: "b1", userId: "u1", staffId: "s1", name: "n", roleKey: "x", permissions: new Set(permissions) }) as unknown as StaffActor;
const image = (id: string, sortOrder: number, businessId = "b1") => ({ id, productId: "p1", storageKey: `k-${id}`, sortOrder, createdAt: new Date(), product: { businessId } });
const order = () => fake.table("productMedia").map((m) => [m.id, m.sortOrder]);

beforeEach(() => {
  fail.audit = false;
  files.clear();
  fake.reset({ productMedia: [image("a", 0), image("b", 1)], contentMedia: [], auditLog: [] });
});

describe("moving a product image", () => {
  it("is audited with its old and new position, in the same transaction", async () => {
    await moveMedia(as("catalog.update"), "a", "down");
    expect(order()).toEqual([["a", 1], ["b", 0]]);
    expect(fake.table("auditLog")).toMatchObject([{ action: "product.media_moved", entityId: "p1", before: { position: 0 }, after: { position: 1 } }]);
    expect(fake.calls.filter((c) => /update$|auditLog/.test(c.key)).every((c) => c.tx)).toBe(true);
  });
  it("is undone when the audit entry cannot be written", async () => {
    fail.audit = true;
    await expect(moveMedia(as("catalog.update"), "a", "down")).rejects.toThrow("audit failed");
    expect(order()).toEqual([["a", 0], ["b", 1]]);
  });
  it("writes nothing at the end of the list, without permission, or for another business", async () => {
    await moveMedia(as("catalog.update"), "a", "up");
    await expect(moveMedia(as("catalog.view"), "a", "down")).rejects.toThrow();
    fake.reset({ productMedia: [image("a", 0, "b2"), image("b", 1, "b2")], auditLog: [] });
    await expect(moveMedia(as("catalog.update"), "a", "down")).rejects.toThrow();
    expect(fake.table("auditLog")).toEqual([]);
  });
});

describe("uploading a content image", () => {
  const file = { name: "x.png", bytes: new Uint8Array([1]) };
  it("records the image and its audit entry together", async () => {
    const { key } = await uploadContentImage(as("content.manage"), file);
    expect(files.has(key)).toBe(true);
    expect(fake.table("contentMedia")).toMatchObject([{ businessId: "b1", storageKey: key, uploadedById: "u1" }]);
    expect(fake.table("auditLog")).toMatchObject([{ action: "content.image_uploaded", after: { key } }]);
  });
  it("leaves neither a file nor a row when the audit entry cannot be written", async () => {
    fail.audit = true;
    await expect(uploadContentImage(as("content.manage"), file)).rejects.toThrow("audit failed");
    expect(files.size).toBe(0);
    expect(fake.table("contentMedia")).toEqual([]);
  });
  it("needs content.manage", async () => {
    await expect(uploadContentImage(as("catalog.update"), file)).rejects.toThrow();
    expect(files.size).toBe(0);
  });
});
