"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { accentSoft, checkContrast, THEME_COLOR_KEYS, THEME_DEFAULTS, THEME_FONTS, themeSchema, type Theme, type ThemeColorKey, type ThemeFont } from "@/modules/settings/theme";
import { saveThemeAction } from "./actions";

const COLOR_LABEL: Record<ThemeColorKey, { label: string; hint: string }> = {
  primary: { label: "Primary", hint: "Buttons and selected options." },
  primaryForeground: { label: "Text on primary", hint: "Button text." },
  accent: { label: "Accent", hint: "Small highlights and badges." },
  background: { label: "Page background", hint: "Behind every page." },
  surfaceMuted: { label: "Muted areas", hint: "Page headers and subtle panels." },
  foreground: { label: "Text", hint: "Main text colour." },
};

export function ThemeForm({ value }: { value: Theme }) {
  const [state, formAction] = useActionState(saveThemeAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [theme, setTheme] = useState<Theme>(value);
  // React resets the form after each save; a reset select loses its controlled value, so it is mounted again.
  const [resets, setResets] = useState(0);
  const parsed = themeSchema.safeParse(theme);
  const checks = parsed.success ? checkContrast(parsed.data) : [];
  const preview = parsed.success ? parsed.data : null;

  return (
    <form action={formAction} onReset={() => setResets((n) => n + 1)} className="grid gap-6 xl:grid-cols-[1fr_20rem]" noValidate>
      <input type="hidden" name="font" value={theme.font} />
      <div className="space-y-6">
        <FormAlert state={state} />
        <Card>
          <CardHeader><CardTitle>Colours</CardTitle></CardHeader>
          <div className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
            {THEME_COLOR_KEYS.map((key) => (
              <Field key={key} id={`theme-${key}`} label={COLOR_LABEL[key].label} hint={COLOR_LABEL[key].hint} error={errors[key]}>
                {(aria) => (
                  <div className="flex gap-2">
                    <input
                      type="color"
                      aria-label={`${COLOR_LABEL[key].label} colour picker`}
                      className="size-10 shrink-0 cursor-pointer rounded-md border border-border-strong bg-surface p-1"
                      value={/^#[0-9a-f]{6}$/i.test(theme[key]) ? theme[key].toLowerCase() : THEME_DEFAULTS[key]}
                      onChange={(e) => setTheme((t) => ({ ...t, [key]: e.target.value }))}
                    />
                    <Input {...aria} name={key} className="font-mono" maxLength={7} value={theme[key]} onChange={(e) => setTheme((t) => ({ ...t, [key]: e.target.value }))} />
                  </div>
                )}
              </Field>
            ))}
          </div>
        </Card>
        <Card className="p-5">
          <Field id="theme-font" label="Fonts" error={errors.font}>
            {(aria) => (
              <Select key={resets} {...aria} value={theme.font} onChange={(e) => setTheme((t) => ({ ...t, font: e.target.value as ThemeFont }))}>
                {Object.entries(THEME_FONTS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </Select>
            )}
          </Field>
        </Card>
        <div className="flex flex-wrap gap-2">
          <SubmitButton pendingLabel="Saving…">Save theme</SubmitButton>
          <Button variant="outline" onClick={() => setTheme({ ...THEME_DEFAULTS })}>Fill in the defaults</Button>
        </div>
      </div>
      <div className="space-y-6">
        <Card>
          <CardHeader><CardTitle>Preview</CardTitle></CardHeader>
          {preview ? (
            <div className="space-y-3 px-5 pb-5 text-sm">
              <div className="space-y-3 rounded-lg border border-border p-4" style={{ backgroundColor: preview.background, color: preview.foreground }}>
                <p className="font-semibold">Text on the page</p>
                <p className="rounded-md p-3" style={{ backgroundColor: preview.surfaceMuted }}>Text on a muted area</p>
                <span className="inline-block rounded-md px-4 py-2 font-medium" style={{ backgroundColor: preview.primary, color: preview.primaryForeground }}>Button</span>{" "}
                <span className="inline-block rounded-full px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: accentSoft(preview), color: preview.accent }}>Badge</span>
              </div>
            </div>
          ) : (
            <p className="px-5 pb-5 text-sm text-muted-foreground">Enter valid colours to see the preview.</p>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>Readability</CardTitle></CardHeader>
          <ul className="space-y-2 px-5 pb-5 text-sm" aria-live="polite">
            {checks.map((c) => (
              <li key={c.label} className="flex items-center justify-between gap-3">
                <span>{c.label}</span>
                <span className="flex items-center gap-2 tabular-nums">
                  {(Math.floor(c.ratio * 100) / 100).toFixed(2)}:1
                  <Badge tone={c.ok ? "success" : "danger"}>{c.ok ? "Readable" : "Too low"}</Badge>
                </span>
              </li>
            ))}
            <li className="text-xs text-muted-foreground">At least 4.5:1 is needed on every line before the theme can be saved.</li>
          </ul>
        </Card>
      </div>
    </form>
  );
}
