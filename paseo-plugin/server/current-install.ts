import { join } from 'node:path';
import { readFileSync } from './io/fs.ts';
import { releaseVersion } from './release-version.ts';

/** The running bundle knows its own version even while the managed source still points to the old checkout. */
export function currentInstall(root: string | null): string | null {
  if (!root) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    return pkg.name === 'workspace-workbench-paseo' && pkg.version === releaseVersion ? root : null;
  } catch {
    return null;
  }
}
