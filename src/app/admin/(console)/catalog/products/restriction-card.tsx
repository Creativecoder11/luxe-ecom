"use client";

import { useActionState, useState } from "react";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { saveRestrictionAction } from "./restriction-actions";

interface Inherited {
  categoryId: string;
  categoryName: string;
  blockedDistrictNames: string[];
  nonReturnable: boolean;
  complianceTags: string[];
  note: string | null;
}

interface Props {
  /** The product, or the category whose products (and subcategories) the restriction applies to. */
  owner: { productId: string } | { categoryId: string };
  districts: { division: string; options: { code: string; name: string }[] }[];
  value: { blockedDistricts: string[]; nonReturnable: boolean; complianceTags: string[]; note: string; inherited: Inherited[] };
  canEdit: boolean;
}

function InheritedList({ items }: { items: Inherited[] }) {
  return (
    <div className="rounded-lg bg-surface-muted p-3 text-sm">
      <p className="font-medium">Inherited</p>
      <ul className="mt-1 space-y-2 text-muted-foreground">
        {items.map((r) => (
          <li key={r.categoryId}>
            <span className="font-medium text-foreground">{r.categoryName}</span>
            <ul className="list-disc pl-5">
              {r.nonReturnable ? <li>Customers cannot return these products</li> : null}
              {r.blockedDistrictNames.length ? <li>No delivery to {r.blockedDistrictNames.join(", ")}</li> : null}
              {r.complianceTags.length ? <li>Tags: {r.complianceTags.join(", ")}</li> : null}
              {r.note ? <li>Note: {r.note}</li> : null}
            </ul>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">These add to the choices below. Change them on the category.</p>
    </div>
  );
}

export function RestrictionCard({ owner, districts, value, canEdit }: Props) {
  const isCategory = "categoryId" in owner;
  const [state, formAction] = useActionState(saveRestrictionAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [blocked, setBlocked] = useState<string[]>(value.blockedDistricts);
  const [nonReturnable, setNonReturnable] = useState(value.nonReturnable);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Restrictions</CardTitle>
        <CardDescription>
          {isCategory
            ? "Apply to every product in this category and its subcategories, in addition to the product's own restrictions."
            : "Where this product cannot be delivered and whether customers can return it. Checked at checkout, on manual orders and on return requests."}
        </CardDescription>
      </CardHeader>
      <form action={formAction} className="space-y-4 px-5 pb-5" noValidate>
        {isCategory ? <input type="hidden" name="categoryId" value={owner.categoryId} /> : <input type="hidden" name="productId" value={owner.productId} />}
        {value.inherited.length ? <InheritedList items={value.inherited} /> : null}
        {blocked.map((code) => <input key={code} type="hidden" name="blockedDistricts" value={code} />)}
        <FormAlert state={state} />
        <fieldset disabled={!canEdit} className="space-y-4">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="nonReturnable" checked={nonReturnable} onChange={(e) => setNonReturnable(e.target.checked)} /> {isCategory ? "Customers cannot return these products" : "Customers cannot return this product"}
          </label>
          <details className="rounded-lg border border-border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">No delivery to {blocked.length ? `${blocked.length} district${blocked.length === 1 ? "" : "s"}` : "any blocked district (none chosen)"}</summary>
            <div className="max-h-80 space-y-3 overflow-y-auto border-t border-border p-3">
              {districts.map((group) => (
                <div key={group.division}>
                  <p className="text-xs font-semibold text-muted-foreground">{group.division}</p>
                  <div className="mt-1 grid grid-cols-2 gap-1 sm:grid-cols-4">
                    {group.options.map((d) => (
                      <label key={d.code} className="flex min-h-8 items-center gap-2 text-sm">
                        <Checkbox checked={blocked.includes(d.code)} onChange={(e) => setBlocked((list) => (e.target.checked ? [...list, d.code] : list.filter((c) => c !== d.code)))} /> {d.name}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
          {errors.blockedDistricts ? <p className="text-xs font-medium text-danger">{errors.blockedDistricts}</p> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="restriction-note" label="Note for shoppers" hint={isCategory ? "Shown on each product page." : "Shown on the product page."} error={errors.note}>
              {(aria) => <Textarea {...aria} name="note" rows={2} maxLength={300} defaultValue={echoed(state, "note") ?? value.note} />}
            </Field>
            <Field id="restriction-tags" label="Compliance tags" hint="For staff, separated by commas." error={errors.complianceTags}>
              {(aria) => <Input {...aria} name="complianceTags" maxLength={500} defaultValue={echoed(state, "complianceTags") ?? value.complianceTags.join(", ")} />}
            </Field>
          </div>
          {canEdit ? <SubmitButton size="sm" pendingLabel="Saving…">Save restrictions</SubmitButton> : null}
        </fieldset>
      </form>
    </Card>
  );
}
