import { LogOut } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountNav } from "@/components/account/account-nav";
import { StorefrontFooter } from "@/components/storefront/footer";
import { StorefrontHeader } from "@/components/storefront/header";
import { StorefrontThemeStyle } from "@/components/storefront/theme-style";
import { Skeleton } from "@/components/ui/display";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { hasWholesalePortal } from "@/modules/wholesale/portal.service";
import { signOutCustomerAction } from "./actions";

export const metadata: Metadata = { title: "My account", robots: { index: false } };

async function AccountShell({ children }: { children: React.ReactNode }) {
  const user = await requireCustomer();
  const wholesale = await hasWholesalePortal(await getBusinessId(), user.id);
  return (
    <div className="mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-0 lg:grid-cols-[14rem_1fr] lg:py-12">
      <aside className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold">My account</h1>
          <p className="truncate text-sm text-muted-foreground">{user.name}</p>
        </div>
        <AccountNav show={wholesale ? ["/account/wholesale"] : []} />
        <form action={signOutCustomerAction}>
          <button type="submit" className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-surface-muted hover:text-foreground">
            <LogOut className="size-4" aria-hidden="true" /> Sign out
          </button>
        </form>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export default function AccountLayout({ children }: LayoutProps<"/account">) {
  return (
    <>
      <StorefrontThemeStyle />
      <StorefrontHeader />
      <main id="main-content" className="flex-1">
        <Suspense
          fallback={
            <div className="mx-auto max-w-7xl space-y-4 px-4 py-12">
              <Skeleton className="h-8 w-48" />
              <Skeleton className="h-40 w-full" />
            </div>
          }
        >
          <AccountShell>{children}</AccountShell>
        </Suspense>
      </main>
      <StorefrontFooter />
    </>
  );
}
