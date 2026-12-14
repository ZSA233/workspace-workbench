import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { previewKind } from '../shared/preview-registry.ts';
import { htmlPreviewPathProtected } from './backend/html-preview-paths.ts';
import { WorkbenchError } from './backend/storage.ts';
import { lstat, realpath } from './io/fs-promises.ts';
import { registeredProjects } from './projects.ts';

const within = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
};

// Additional roots are a host setting, never a path supplied by a panel.
// Return the file's parent only for use with an exact-file read restriction.
export async function externalPreviewParent(requested: string) {
  const denied = () => new WorkbenchError('path_outside_root', 'File is outside the session Workspace and allowed preview folders');
  if (!isAbsolute(requested) || requested !== resolve(requested) || previewKind(requested) === 'source' ||
      requested.includes('\0') || requested.split(sep).some(part => part.startsWith('.') || /[\x00-\x1f:]/.test(part)) ||
      htmlPreviewPathProtected(requested.split(sep))) throw denied();
  const home = homedir();
  const extra = (process.env.WORKBENCH_PREVIEW_DIRECTORIES || '').split(delimiter);
  const roots = [join(home, 'Downloads'), ...extra];
  if (!roots.some(root => isAbsolute(root) && root === resolve(root) && dirname(root) !== root &&
      !within(root, home) && within(root, requested) && root !== requested)) throw denied();
  const paseo = resolve(process.env.PASEO_HOME?.replace(/^~(?=\/|$)/, home) || join(home, '.paseo'));
  if (within(paseo, requested) || registeredProjects().some(project =>
    [project.stateRoot, project.workspaceRoot, project.recordsRoot, project.treesRoot, project.configPath, project.socketPath]
      .some(root => within(root, requested)))) throw denied();
  const parent = dirname(requested);
  if (await realpath(parent) !== parent || (await lstat(parent)).isSymbolicLink()) throw denied();
  const file = await lstat(requested);
  if (!file.isFile() || file.nlink !== 1 || await realpath(requested) !== requested) throw denied();
  return parent;
}
