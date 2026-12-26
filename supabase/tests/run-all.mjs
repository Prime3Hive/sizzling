// Runs every database test in this folder, each in its own in-memory Postgres.
import { spawnSync } from 'child_process';
import { readdirSync } from 'fs';
import { fileURLToPath } from 'url';
const dir = fileURLToPath(new URL('.', import.meta.url));
let failed = 0;
for (const f of readdirSync(dir).filter((n) => /^t_.*\.mjs$/.test(n)).sort()) {
  const r = spawnSync(process.execPath, ['go.mjs', f], { cwd: dir, encoding: 'utf8' });
  const lines = (r.stdout || '').trim().split('\n');
  const bad = lines.filter((l) => l.startsWith('FAIL') || l.startsWith('ERROR'));
  console.log(`${r.status === 0 ? 'ok  ' : 'FAIL'} ${f}: ${lines[lines.length - 1]}`);
  for (const l of bad) console.log('     ' + l);
  if (r.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
