import { AttributionCapture } from "@/components/storefront/attribution-capture";
import { CartDrawer } from "@/components/storefront/cart-drawer/cart-drawer";
import { StorefrontFooter } from "@/components/storefront/footer";
import { StorefrontHeader } from "@/components/storefront/header";
import { StorefrontThemeStyle } from "@/components/storefront/theme-style";
import { WebVitals } from "@/components/storefront/web-vitals";

export default function StorefrontLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <StorefrontThemeStyle />
      <div id="top" />
      <StorefrontHeader />
      <main id="main-content" className="flex-1 overflow-x-clip">
        {children}
      </main>
      <StorefrontFooter />
      <CartDrawer />
      <AttributionCapture />
      <WebVitals />
    </>
  );
}
