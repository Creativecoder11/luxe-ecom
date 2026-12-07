import { getStorefrontThemeCss } from "@/modules/settings/theme.service";

/** CSS variables of the saved theme. The string holds only schema-checked hex colours and fixed font stacks. */
export async function StorefrontThemeStyle() {
  const css = await getStorefrontThemeCss();
  return css ? <style>{css}</style> : null;
}
