/** Order progress list, as shown on the account order page. Labels and dates come formatted from the server. */
export function OrderTimeline({ steps }: { steps: { label: string; at: string }[] }) {
  return (
    <ol className="space-y-3 text-sm">
      {steps.map((step, i) => (
        <li key={i} className="border-l-2 border-primary pl-3">
          <p className="font-medium">{step.label}</p>
          <p className="text-xs text-muted-foreground">{step.at}</p>
        </li>
      ))}
    </ol>
  );
}
