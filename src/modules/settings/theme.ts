import { z } from "zod";

/**
 * Storefront theme. Pure, so the schema, colour maths and generated CSS are unit-testable.
 * Every field maps to a CSS variable that already exists in src/app/globals.css; nothing else can be set,
 * and only strings that passed the schema reach the style block.
 */

export const THEME_COLOR_KEYS = ["primary", "primaryForeground", "accent", "background", "surfaceMuted", "foreground"] as const;
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

/** Same values as :root in globals.css. */
export const THEME_DEFAULTS = {
  primary: "#17161b",
  primaryForeground: "#ffffff",
  accent: "#9c4f3c",
  background: "#ffffff",
  surfaceMuted: "#f6f5f2",
  foreground: "#17161b",
  font: "default",
} as const;

/** Text colours that stay fixed but sit on the themed backgrounds. */
const FIXED = { surface: "#ffffff", mutedForeground: "#5d5a63", primaryHover: "#2e2c33", accentSoft: "#f6ebe6" } as const;

export const THEME_FONTS = {
  default: "Manrope headings, Inter text",
  inter: "Inter everywhere",
  system: "The visitor's system font",
  serif: "Serif headings, Inter text",
} as const;
export type ThemeFont = keyof typeof THEME_FONTS;

/** Fonts already loaded by the root layout, or installed on every device; nothing is downloaded. */
const FONT_VARIABLES: Record<ThemeFont, Record<string, string>> = {
  default: {},
  inter: { "--font-manrope": "var(--font-inter)", "--font-display": "var(--font-inter), ui-sans-serif, system-ui, sans-serif" },
  system: {
    "--font-inter": "ui-sans-serif, system-ui",
    "--font-manrope": "ui-sans-serif, system-ui",
    "--font-sans": "ui-sans-serif, system-ui, sans-serif",
    "--font-display": "ui-sans-serif, system-ui, sans-serif",
  },
  serif: { "--font-manrope": "Georgia, Cambria, serif", "--font-display": "Georgia, Cambria, serif" },
};

const hex = (fallback: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, "Use a colour such as #17161b")
    .default(fallback);

export const themeSchema = z.object({
  primary: hex(THEME_DEFAULTS.primary),
  primaryForeground: hex(THEME_DEFAULTS.primaryForeground),
  accent: hex(THEME_DEFAULTS.accent),
  background: hex(THEME_DEFAULTS.background),
  surfaceMuted: hex(THEME_DEFAULTS.surfaceMuted),
  foreground: hex(THEME_DEFAULTS.foreground),
  font: z.enum(["default", "inter", "system", "serif"]).default("default"),
});
export type Theme = z.infer<typeof themeSchema>;

/** Stored data is never trusted: anything that does not pass the schema means the default theme. */
export function parseTheme(data: unknown): Theme {
  const parsed = themeSchema.safeParse(data ?? {});
  return parsed.success ? parsed.data : themeSchema.parse({});
}

// ── Colour maths (WCAG 2.x) ────────────────────────────────────────────────

type Rgb = [number, number, number];

function toRgb(color: string): Rgb {
  return [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as Rgb;
}

function mix(color: string, other: string, amount: number): string {
  const a = toRgb(color);
  const b = toRgb(other);
  return `#${a.map((v, i) => Math.round(v + ((b[i] ?? 0) - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}

export function luminance(color: string): number {
  const [r, g, b] = toRgb(color).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Pressed/hovered primary: away from the text colour, except where the primary is already near black or white. */
export function primaryHover(theme: Pick<Theme, "primary" | "primaryForeground">): string {
  if (theme.primary === THEME_DEFAULTS.primary) return FIXED.primaryHover;
  const l = luminance(theme.primary);
  const lightText = luminance(theme.primaryForeground) > l;
  if (lightText) return l < 0.02 ? mix(theme.primary, "#ffffff", 0.12) : mix(theme.primary, "#000000", 0.15);
  return l > 0.9 ? mix(theme.primary, "#000000", 0.08) : mix(theme.primary, "#ffffff", 0.2);
}

export function accentSoft(theme: Pick<Theme, "accent">): string {
  return theme.accent === THEME_DEFAULTS.accent ? FIXED.accentSoft : mix(theme.accent, "#ffffff", 0.9);
}

export const MIN_CONTRAST = 4.5;

export interface ContrastCheck {
  /** Field the problem is reported on. */
  field: ThemeColorKey;
  label: string;
  ratio: number;
  ok: boolean;
}

/** Every text/background pair the theme can affect, against WCAG AA for normal text. */
export function checkContrast(theme: Theme): ContrastCheck[] {
  const pairs: [ThemeColorKey, string, string, string][] = [
    ["primaryForeground", "Button text on the primary colour", theme.primaryForeground, theme.primary],
    ["primaryForeground", "Button text on the hovered primary colour", theme.primaryForeground, primaryHover(theme)],
    ["foreground", "Text on the page background", theme.foreground, theme.background],
    ["foreground", "Text on muted areas", theme.foreground, theme.surfaceMuted],
    ["foreground", "Text on white cards", theme.foreground, FIXED.surface],
    ["background", "Secondary text on the page background", FIXED.mutedForeground, theme.background],
    ["surfaceMuted", "Secondary text on muted areas", FIXED.mutedForeground, theme.surfaceMuted],
    ["accent", "Accent text on the page background", theme.accent, theme.background],
    ["accent", "Accent text on white cards", theme.accent, FIXED.surface],
    ["accent", "Accent text on the soft accent colour", theme.accent, accentSoft(theme)],
  ];
  return pairs.map(([field, label, a, b]) => {
    const ratio = contrastRatio(a, b);
    return { field, label, ratio, ok: ratio >= MIN_CONTRAST };
  });
}

/** First failing pair per field, as form errors (empty when the theme is readable). */
export function contrastErrors(theme: Theme): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const check of checkContrast(theme)) {
    // Rounded down, so 4.49 is never shown as 4.5.
    if (!check.ok) errors[check.field] ??= `${check.label} has a contrast of ${(Math.floor(check.ratio * 100) / 100).toFixed(2)}:1. At least ${MIN_CONTRAST}:1 is needed.`;
  }
  return errors;
}

/**
 * CSS for the storefront, or null when nothing differs from the defaults. Variables are set on `body`, which
 * leaves the admin alone: [data-theme="admin"] sits inside body and defines its own values.
 */
export function themeCss(theme: Theme): string | null {
  const vars: Record<string, string> = {};
  if (theme.primary !== THEME_DEFAULTS.primary) {
    vars["--primary"] = theme.primary;
    vars["--primary-hover"] = primaryHover(theme);
  }
  if (theme.primaryForeground !== THEME_DEFAULTS.primaryForeground) vars["--primary-foreground"] = theme.primaryForeground;
  if (theme.accent !== THEME_DEFAULTS.accent) {
    vars["--accent"] = theme.accent;
    vars["--accent-soft"] = accentSoft(theme);
  }
  if (theme.background !== THEME_DEFAULTS.background) vars["--background"] = theme.background;
  if (theme.surfaceMuted !== THEME_DEFAULTS.surfaceMuted) vars["--surface-muted"] = theme.surfaceMuted;
  if (theme.foreground !== THEME_DEFAULTS.foreground) vars["--foreground"] = theme.foreground;
  Object.assign(vars, FONT_VARIABLES[theme.font]);
  const entries = Object.entries(vars);
  return entries.length ? `body{${entries.map(([k, v]) => `${k}:${v}`).join(";")}}` : null;
}
