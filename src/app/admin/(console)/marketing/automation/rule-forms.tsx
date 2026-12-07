"use client";

import { Plus, Trash2 } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { ACTION_LABEL, AUTOMATION_EVENTS, factChoices, FACTS, OPERATORS, operatorsFor, type ActionType, type AutomationAction, type AutomationCondition, type AutomationEvent, type FactKey, type Operator } from "@/modules/automation/rules";
import { saveRuleAction, switchRuleAction } from "./actions";

type ConditionRow = { id: number; fact: FactKey; op: Operator; value: string };
type ActionRow = { id: number; type: ActionType; title: string; assigneeId: string; dueInHours: string; body: string; kind: string; note: string; tag: string };

interface Props {
  value?: { id: string; name: string; event: AutomationEvent; conditions: AutomationCondition[]; actions: AutomationAction[] };
  staff: { id: string; name: string }[];
  districts: { code: string; name: string }[];
}

const emptyAction = (id: number, type: ActionType): ActionRow => ({ id, type, title: "", assigneeId: "", dueInHours: "24", body: "", kind: "", note: "", tag: "" });

function toRow(a: AutomationAction, id: number): ActionRow {
  const row = emptyAction(id, a.type);
  if (a.type === "task") return { ...row, title: a.title, assigneeId: a.assigneeId, dueInHours: String(a.dueInHours) };
  if (a.type === "order_note") return { ...row, body: a.body };
  if (a.type === "risk_flag") return { ...row, kind: a.kind, note: a.note };
  return { ...row, tag: a.tag };
}

function toAction(r: ActionRow) {
  if (r.type === "task") return { type: r.type, title: r.title, assigneeId: r.assigneeId, dueInHours: r.dueInHours };
  if (r.type === "order_note") return { type: r.type, body: r.body };
  if (r.type === "risk_flag") return { type: r.type, kind: r.kind, note: r.note };
  return { type: r.type, tag: r.tag };
}

export function RuleForm({ value, staff, districts }: Props) {
  const [state, formAction] = useActionState(saveRuleAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [name, setName] = useState(value?.name ?? "");
  const [event, setEvent] = useState<AutomationEvent>(value?.event ?? "order.placed");
  const [conditions, setConditions] = useState<ConditionRow[]>(() => (value?.conditions ?? []).map((c, i) => ({ ...c, id: i })));
  const [actions, setActions] = useState<ActionRow[]>(() => (value?.actions.length ? value.actions.map(toRow) : [emptyAction(0, "task")]));
  const [nextId, setNextId] = useState(100);

  // "New status" and "Previous status" exist only for status-change events.
  const availableFacts = FACTS.filter((f) => f.kind !== "choice" || f.key === "order.district" || factChoices(f.key, event).length > 0);
  const choices = (fact: FactKey) => (fact === "order.district" ? districts.map((d) => ({ value: d.code, label: d.name })) : factChoices(fact, event));
  const kindOf = (fact: FactKey) => FACTS.find((f) => f.key === fact)!.kind;
  const setCondition = (id: number, patch: Partial<ConditionRow>) => setConditions((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const setAction = (id: number, patch: Partial<ActionRow>) => setActions((rows) => rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const changeEvent = (next: AutomationEvent) => {
    setEvent(next);
    // Status values differ per event: conditions on them start over.
    setConditions((rows) => rows.filter((r) => r.fact !== "event.to" && r.fact !== "event.from"));
  };
  const changeFact = (id: number, fact: FactKey) => setCondition(id, { fact, op: operatorsFor(kindOf(fact))[0]!, value: "" });
  const takeId = () => {
    setNextId((n) => n + 1);
    return nextId;
  };

  const payload = JSON.stringify({ name, event, conditions: conditions.map(({ fact, op, value: v }) => ({ fact, op, value: v })), actions: actions.map(toAction) });
  return (
    <form action={formAction} className="space-y-6" noValidate>
      {value ? <input type="hidden" name="ruleId" value={value.id} /> : null}
      <input type="hidden" name="payload" value={payload} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="rule-name" label="Rule name" error={errors.name} required>
          {(aria) => <Input {...aria} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field id="rule-event" label="When" error={errors.event}>
          {(aria) => (
            <Select {...aria} value={event} onChange={(e) => changeEvent(e.target.value as AutomationEvent)}>
              {AUTOMATION_EVENTS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </Select>
          )}
        </Field>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold">Only if (all must be true)</legend>
        {conditions.length === 0 ? <p className="text-sm text-muted-foreground">No conditions: the rule runs every time.</p> : null}
        {conditions.map((c, i) => {
          const kind = kindOf(c.fact);
          return (
            <div key={c.id} className="grid items-start gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_9rem_1fr_auto]">
              <Select aria-label="Field" value={c.fact} onChange={(e) => changeFact(c.id, e.target.value as FactKey)}>
                {availableFacts.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </Select>
              <Select aria-label="Comparison" value={c.op} onChange={(e) => setCondition(c.id, { op: e.target.value as Operator })}>
                {operatorsFor(kind).map((op) => <option key={op} value={op}>{OPERATORS[op]}</option>)}
              </Select>
              <Field id={`cond-${c.id}`} label="Value" error={errors[`conditions.${i}.value`]}>
                {(aria) =>
                  kind === "choice" ? (
                    <Select {...aria} value={c.value} onChange={(e) => setCondition(c.id, { value: e.target.value })}>
                      <option value="">Choose…</option>
                      {choices(c.fact).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  ) : (
                    <Input {...aria} inputMode="decimal" value={c.value} onChange={(e) => setCondition(c.id, { value: e.target.value })} />
                  )
                }
              </Field>
              <Button variant="ghost" size="icon" aria-label="Remove condition" onClick={() => setConditions((rows) => rows.filter((r) => r.id !== c.id))}><Trash2 /></Button>
            </div>
          );
        })}
        {conditions.length < 10 ? (
          <Button size="sm" variant="outline" onClick={() => setConditions([...conditions, { id: takeId(), fact: "order.total", op: "gte", value: "" }])}><Plus /> Add condition</Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold">Then</legend>
        {errors.actions ? <p className="text-sm text-danger">{errors.actions}</p> : null}
        {actions.map((a, i) => {
          const err = (key: string) => errors[`actions.${i}.${key}`];
          return (
            <div key={a.id} className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex gap-2">
                <Select aria-label="Action" value={a.type} onChange={(e) => setAction(a.id, { type: e.target.value as ActionType })}>
                  {(Object.keys(ACTION_LABEL) as ActionType[]).map((t) => <option key={t} value={t}>{ACTION_LABEL[t]}</option>)}
                </Select>
                {actions.length > 1 ? <Button variant="ghost" size="icon" aria-label="Remove action" onClick={() => setActions((rows) => rows.filter((r) => r.id !== a.id))}><Trash2 /></Button> : null}
              </div>
              {a.type === "task" ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field id={`act-title-${a.id}`} label="Task" error={err("title")} required>{(aria) => <Input {...aria} value={a.title} maxLength={200} onChange={(e) => setAction(a.id, { title: e.target.value })} />}</Field>
                  <Field id={`act-who-${a.id}`} label="Assign to" error={err("assigneeId")} required>
                    {(aria) => (
                      <Select {...aria} value={a.assigneeId} onChange={(e) => setAction(a.id, { assigneeId: e.target.value })}>
                        <option value="">Choose…</option>
                        {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </Select>
                    )}
                  </Field>
                  <Field id={`act-due-${a.id}`} label="Due in hours" error={err("dueInHours")} required>{(aria) => <Input {...aria} inputMode="numeric" value={a.dueInHours} onChange={(e) => setAction(a.id, { dueInHours: e.target.value })} />}</Field>
                </div>
              ) : null}
              {a.type === "order_note" ? <Field id={`act-body-${a.id}`} label="Note" error={err("body")} hint="Staff only." required>{(aria) => <Textarea {...aria} rows={2} maxLength={500} value={a.body} onChange={(e) => setAction(a.id, { body: e.target.value })} />}</Field> : null}
              {a.type === "risk_flag" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id={`act-kind-${a.id}`} label="Flag" error={err("kind")} hint="A flag asks a person to look. It never blocks the order." required>{(aria) => <Input {...aria} value={a.kind} maxLength={60} onChange={(e) => setAction(a.id, { kind: e.target.value })} />}</Field>
                  <Field id={`act-note-${a.id}`} label="Explanation" error={err("note")}>{(aria) => <Input {...aria} value={a.note} maxLength={300} onChange={(e) => setAction(a.id, { note: e.target.value })} />}</Field>
                </div>
              ) : null}
              {a.type === "customer_tag" ? <Field id={`act-tag-${a.id}`} label="Tag" error={err("tag")} required>{(aria) => <Input {...aria} value={a.tag} maxLength={40} onChange={(e) => setAction(a.id, { tag: e.target.value })} />}</Field> : null}
            </div>
          );
        })}
        {actions.length < 5 ? <Button size="sm" variant="outline" onClick={() => setActions([...actions, emptyAction(takeId(), "order_note")])}><Plus /> Add action</Button> : null}
      </fieldset>
      <FormAlert state={state} />
      <SubmitButton pendingLabel="Saving…">{value ? "Save rule" : "Create rule"}</SubmitButton>
    </form>
  );
}

export function SwitchRuleForm({ ruleId, active }: { ruleId: string; active: boolean }) {
  const [state, formAction] = useActionState(switchRuleAction, null);
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={formAction} onSubmit={() => setConfirming(false)} className="space-y-2">
      <input type="hidden" name="ruleId" value={ruleId} />
      <input type="hidden" name="active" value={String(!active)} />
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">{active ? "Stop running this rule? Its history is kept." : "Run this rule on every matching event from now on?"}</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" variant={active ? "outline" : "primary"} pendingLabel="Saving…">{active ? "Switch off" : "Switch on"}</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>{active ? "Switch off…" : "Switch on…"}</Button>
      )}
      <FormAlert state={state} />
    </form>
  );
}
