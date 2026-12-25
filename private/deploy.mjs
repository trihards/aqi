// Deploys the Worker and gives it the two link hashes held as Cloudflare *build* secrets (Settings > Build).
// Those secrets are the single source of truth: a missing one is written as "off", which refuses that link.
// Values are never printed.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dry = process.argv.includes('--dry-run');
if (!process.env.WORKERS_CI && !dry) { console.error('Run this from Cloudflare’s build only: anywhere else it would turn both links off.'); process.exit(1); }
const secrets = {};
for (const name of ['LINK_1', 'LINK_2']) {
  const v = (process.env[name] || '').trim().toLowerCase();
  if (v && !/^[0-9a-f]{64}$/.test(v)) {
    console.error(`${name} is not a code from the link maker (64 letters and numbers).${v.includes('#k=') ? ' It looks like the private link itself. Make a new pair, because that link is now stored here.' : ''}`);
    process.exit(1);
  }
  secrets[name] = v || 'off';
  console.log(`${name}: ${v ? 'on' : 'off'}`);
}
const dir = mkdtempSync(join(tmpdir(), 'aqi-')), file = join(dir, 'secrets.json');
let code = 1;
try {
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  code = spawnSync('npx', ['wrangler', 'deploy', '--secrets-file', file, ...(dry ? ['--dry-run'] : [])], { stdio: 'inherit' }).status ?? 1;
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(code);
