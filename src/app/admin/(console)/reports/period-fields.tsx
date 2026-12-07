"use client";

import { useState } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";

interface Props {
  /** Selected preset, or "custom" when dates are in use. */
  preset: string;
  from: string;
  to: string;
  today: string;
  presets: { value: string; label: string }[];
}

/** Period preset plus custom dates: choosing one clears the other, so the form never sends both. */
export function PeriodFields({ preset, from, to, today, presets }: Props) {
  const [choice, setChoice] = useState(preset);
  const [dates, setDates] = useState({ from, to });
  const setDate = (key: "from" | "to", value: string) => {
    const next = { ...dates, [key]: value };
    setDates(next);
    setChoice(next.from || next.to ? "custom" : "month");
  };
  return (
    <>
      <Field id="rf-period" label="Period">
        {(aria) => (
          <Select
            {...aria}
            name="period"
            value={choice}
            onChange={(e) => {
              setChoice(e.target.value);
              if (e.target.value !== "custom") setDates({ from: "", to: "" });
            }}
          >
            {presets.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            <option value="custom">Custom dates</option>
          </Select>
        )}
      </Field>
      <Field id="rf-from" label="From">
        {(aria) => <Input {...aria} type="date" name="from" max={dates.to || today} value={dates.from} onChange={(e) => setDate("from", e.target.value)} />}
      </Field>
      <Field id="rf-to" label="To">
        {(aria) => <Input {...aria} type="date" name="to" min={dates.from || undefined} max={today} value={dates.to} onChange={(e) => setDate("to", e.target.value)} />}
      </Field>
    </>
  );
}
