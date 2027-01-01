// Appendix D build-time assertions: bundle src/data/days.ts and execute it.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const res = await build({
  entryPoints: ['src/data/days.ts'],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  write: false,
  logLevel: 'error',
});
const dir = mkdtempSync(join(tmpdir(), 'sc-'));
const file = join(dir, 'days.mjs');
writeFileSync(file, res.outputFiles[0].text);
const mod = await import(pathToFileURL(file).href);
const days = mod.DAYS;
if (!Array.isArray(days) || days.length !== 84) throw new Error('verify: not 84 days');
console.log(`verify-plan OK: 84 days, ${days[0].date} → ${days[83].date}, checkpoints on`,
  [7,14,21,28,42,56,70,84].map(n => days[n-1].date).join(','));
