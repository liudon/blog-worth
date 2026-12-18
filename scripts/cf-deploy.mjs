#!/usr/bin/env node
/**
 * Optional Cloudflare Workers deploy wrapper for binding an account-specific KV namespace
 * via build environment variable `WORTH_CACHE_KV_ID` without committing private IDs to git.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseConfigPath = path.join(ROOT, 'wrangler.jsonc');
const tempConfigPath = path.join(ROOT, '.wrangler.deploy.json');
const kvId = String(process.env.WORTH_CACHE_KV_ID || '').trim();

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

if (!kvId) {
  execFileSync(npxCmd, ['wrangler', 'deploy', ...process.argv.slice(2)], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  process.exit(0);
}

const config = JSON.parse(fs.readFileSync(baseConfigPath, 'utf8'));
config.kv_namespaces = [{ binding: 'WORTH_CACHE', id: kvId }];
fs.writeFileSync(tempConfigPath, JSON.stringify(config, null, 2), 'utf8');

try {
  execFileSync(npxCmd, ['wrangler', 'deploy', '--config', tempConfigPath, ...process.argv.slice(2)], {
    cwd: ROOT,
    stdio: 'inherit',
  });
} finally {
  fs.rmSync(tempConfigPath, { force: true });
}
