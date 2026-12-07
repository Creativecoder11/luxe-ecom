"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { ATTENDANCE_STATUS, ATTENDANCE_STATUSES } from "@/modules/hr/rules";
import { saveAttendanceAction } from "../actions";

interface Row {
  employeeId: string;
  code: string;
  name: string;
  department: string | null;
  status: string | null;
  checkIn: string;
  checkOut: string;
  note: string;
  version: string;
}

type Draft = Pick<Row, "checkIn" | "checkOut" | "note"> & { status: string };

const draftOf = (r: Row): Draft => ({ status: r.status ?? "", checkIn: r.checkIn, checkOut: r.checkOut, note: r.note });

/** Sends only the rows that changed. An edit counts only for the version it was made on, so saved rows drop their edits. */
export function AttendanceSheet({ day, rows }: { day: string; rows: Row[] }) {
  const [state, formAction] = useActionState(saveAttendanceAction, null);
  const [edits, setEdits] = useState<Record<string, Draft & { version: string }>>({});
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const current = (r: Row): Draft => {
    const edit = edits[r.employeeId];
    return edit && edit.version === r.version ? { status: edit.status, checkIn: edit.checkIn, checkOut: edit.checkOut, note: edit.note } : draftOf(r);
  };
  const update = (r: Row, patch: Partial<Draft>) => setEdits((d) => ({ ...d, [r.employeeId]: { ...current(r), ...patch, version: r.version } }));
  const changed = rows.filter((r) => {
    const draft = current(r);
    const before = draftOf(r);
    return draft.status !== "" && (Object.keys(before) as (keyof Draft)[]).some((k) => before[k] !== draft[k]);
  });
  const unrecorded = rows.filter((r) => current(r).status === "");
  const payload = JSON.stringify({ day, rows: changed.map((r) => ({ employeeId: r.employeeId, version: r.version, ...current(r) })) });

  return (
    <form action={formAction}>
      <input type="hidden" name="payload" value={payload} />
      <div className="flex flex-wrap items-center gap-3 p-4">
        <SubmitButton size="sm" disabled={changed.length === 0} pendingLabel="Saving…">Save {changed.length} changed row(s)</SubmitButton>
        {unrecorded.length ? (
          <Button size="sm" variant="outline" onClick={() => setEdits((d) => ({ ...d, ...Object.fromEntries(unrecorded.map((r) => [r.employeeId, { ...current(r), status: "PRESENT", version: r.version }])) }))}>Mark {unrecorded.length} unrecorded as present</Button>
        ) : null}
      </div>
      <div className="px-4"><FormAlert state={state} /></div>
      <Table>
        <THead><tr><Th>Employee</Th><Th>Status</Th><Th>In</Th><Th>Out</Th><Th>Note</Th></tr></THead>
        <TBody>
          {rows.map((r) => {
            const draft = current(r);
            return (
              <Tr key={r.employeeId}>
                <Td className="min-w-40">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground"><span className="font-mono">{r.code}</span>{r.department ? ` · ${r.department}` : ""}</p>
                  {errors[r.employeeId] ? <p className="text-xs font-medium text-danger">{errors[r.employeeId]}</p> : null}
                </Td>
                <Td>
                  <Select aria-label={`Status of ${r.name}`} value={draft.status} onChange={(e) => update(r, { status: e.target.value })} className="h-9 w-36">
                    {r.status ? null : <option value="">Not recorded</option>}
                    {ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{ATTENDANCE_STATUS[s].label}</option>)}
                  </Select>
                </Td>
                <Td><Input aria-label={`Check-in of ${r.name}`} type="time" value={draft.checkIn} onChange={(e) => update(r, { checkIn: e.target.value })} className="h-9 w-32" /></Td>
                <Td><Input aria-label={`Check-out of ${r.name}`} type="time" value={draft.checkOut} onChange={(e) => update(r, { checkOut: e.target.value })} className="h-9 w-32" /></Td>
                <Td><Input aria-label={`Note for ${r.name}`} maxLength={200} value={draft.note} onChange={(e) => update(r, { note: e.target.value })} className="h-9 w-48" /></Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
    </form>
  );
}
