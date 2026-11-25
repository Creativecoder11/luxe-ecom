/**
 * Turns an existing account into a staff member with a role. Use this instead of editing
 * `users.kind` by hand: staff sign-in also needs a `staff_members` row with a role, and the
 * change is written to the audit log so other developers can see who was promoted and when.
 *
 * Usage: pnpm staff:promote --email someone@example.com --role store_admin
 * Roles: owner, store_admin, catalog_manager, order_agent, courier_operator, crm_agent,
 *        marketing_manager, finance_officer, inventory_operator
 *
 * Existing sessions are revoked, so the person must sign in again at /admin/login.
 * The customer's orders, addresses and wishlist are left as they are.
 */
import "dotenv/config";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { DEFAULT_BUSINESS_SLUG } from "../src/config/business";
import { SYSTEM_ROLES } from "../src/modules/identity/permissions";

const { values } = parseArgs({ options: { email: { type: "string" }, role: { type: "string" } } });
if (!values.email || !values.role) {
  console.error("Usage: pnpm staff:promote --email someone@example.com --role store_admin");
  console.error(`Roles: ${SYSTEM_ROLES.map((r) => r.key).join(", ")} (or a custom role key)`);
  process.exit(1);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

async function main() {
  const email = values.email!.trim().toLowerCase();
  const business = await prisma.business.findUniqueOrThrow({ where: { slug: DEFAULT_BUSINESS_SLUG } });
  const user = await prisma.user.findUnique({ where: { email }, include: { staffMember: { include: { role: true } } } });
  if (!user) throw new Error(`No account with email ${email}. Ask them to register first, or create staff from Admin → Staff.`);
  const role = await prisma.role.findUnique({ where: { businessId_key: { businessId: business.id, key: values.role! } } });
  if (!role) throw new Error(`No role "${values.role}". Run pnpm bootstrap:owner or pnpm db:seed to create the system roles.`);

  const before = { kind: user.kind, role: user.staffMember?.role.key ?? null, staffStatus: user.staffMember?.status ?? null };
  const revoked = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { kind: "STAFF" } });
    const staff = await tx.staffMember.upsert({
      where: { userId: user.id },
      create: { businessId: business.id, userId: user.id, roleId: role.id },
      update: { roleId: role.id, status: "ACTIVE" },
    });
    const { count } = await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        businessId: business.id,
        actorType: "SYSTEM",
        action: "staff.promoted_by_script",
        entityType: "StaffMember",
        entityId: staff.id,
        before,
        after: { kind: "STAFF", role: role.key, staffStatus: "ACTIVE", email },
      },
    });
    return count;
  });

  console.log(`${email} is now staff with role "${role.name}" (${role.key}).`);
  console.log(`Signed out of ${revoked} session(s). Sign in at /admin/login.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
