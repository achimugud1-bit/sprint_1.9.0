export default function RulesBanner({ lines, kind = 'info' }: { lines: string[]; kind?: 'info' | 'warn' }) {
  if (!lines.length) return null;
  return (
    <div className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${
      kind === 'warn' ? 'border-amber/50 bg-amber/10 text-amber' : 'border-green-deep/60 bg-green-deep/10 text-cream'
    }`}>
      <ul className="list-disc pl-5 space-y-0.5">
        {lines.map((l, i) => <li key={i}>{l}</li>)}
      </ul>
    </div>
  );
}
