import { useApp } from '../lib/AppContext';
import { studyPauseStatus, type Scenario } from '../lib/logic';
import { todayIso } from '../lib/dates';

const SCENARIOS: Array<{ id: Scenario; label: string; note: string }> = [
  { id: 'A', label: 'Scenario A', note: 'Season 2: 2.5h/day (placeholder, not in the guide).' },
  { id: 'B', label: 'Scenario B (base)', note: '1.5h/day in Season 2: 30m outreach floor + 1h delivery.' },
  { id: 'C', label: 'Scenario C', note: 'Season 2: 4h/day (placeholder, not in the guide).' },
];

export default function Settings() {
  const { state, update } = useApp();
  const pause = studyPauseStatus(state, todayIso());

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Learn2Earn</h2>
        <label className="flex items-start justify-between gap-3">
          <span>
            <span className="block font-medium">Learn2Earn Clearance Granted</span>
            <span className="text-xs text-paper/60">Off: locked client tasks show their fallback. On: full tasks appear.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Learn2Earn Clearance Granted"
            checked={state.clearance}
            onChange={(e) => update((s) => ({ ...s, clearance: e.target.checked }))}
            className="mt-1 h-5 w-5 shrink-0 accent-[#9ecb5a]"
          />
        </label>
      </section>

      <section className="card space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Season 2 scenario</h2>
        <div className="space-y-2" role="radiogroup" aria-label="Season 2 scenario">
          {SCENARIOS.map((sc) => (
            <label key={sc.id} className="flex items-start gap-3 rounded-xl border border-paper/10 p-3">
              <input
                type="radio"
                name="scenario"
                value={sc.id}
                checked={state.scenario === sc.id}
                onChange={() => update((s) => ({ ...s, scenario: sc.id }))}
                className="mt-1 accent-[#9ecb5a]"
              />
              <span>
                <span className="block font-medium">{sc.label}</span>
                <span className="text-xs text-paper/60">{sc.note}</span>
              </span>
            </label>
          ))}
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Evidence folder</h2>
        <label className="block space-y-1">
          <span className="text-sm">Folder label for evidence paths</span>
          <input
            value={state.folderPath}
            onChange={(e) => update((s) => ({ ...s, folderPath: e.target.value }))}
            className="w-full rounded-xl border border-paper/20 bg-ink px-3 py-2 font-mono text-sm"
          />
        </label>
        <p className="text-xs leading-relaxed text-paper/60">
          Browsers and the Android app cannot write directly into an arbitrary folder. Files are saved on the device
          under their exact guide names. Use Download to save a copy to the folder above, with the same name.
        </p>
      </section>

      <section className="card space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Study pause (CS50 / freeCodeCamp)</h2>
        <p className="text-sm">
          Status: <strong className={pause.lifted ? 'text-shopify' : 'text-amber'}>{pause.lifted ? 'lifted' : 'paused'}</strong>
          <span className="block text-xs text-paper/60">{pause.reason}</span>
        </p>
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={state.studyPauseLiftedManually}
            onChange={(e) => update((s) => ({ ...s, studyPauseLiftedManually: e.target.checked }))}
            className="h-5 w-5 accent-[#9ecb5a]"
          />
          Lift the study pause manually
        </label>
      </section>
    </div>
  );
}
