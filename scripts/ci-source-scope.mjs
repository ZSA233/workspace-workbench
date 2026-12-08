#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVersion, checkMetadata } from './version.mjs';

/** An exact version tag owns one full release verification. PRs and new commits still verify. */
export function releaseOwnsVerification(root, event) {
  if (event !== 'push') return false;
  const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  parseVersion(version);
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try { return git(['rev-parse', `refs/tags/v${version}^{commit}`]) === git(['rev-parse', 'HEAD']); }
  catch { return false; }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const errors = await checkMetadata(root);
  if (errors.length) throw Error(errors.join('\n'));
  const verify = !releaseOwnsVerification(root, process.env.GITHUB_EVENT_NAME);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verify=${verify}\n`);
  console.log(verify ? 'Verify this commit' : 'Exact release tag owns the full verification; skip the duplicate branch run');
}
