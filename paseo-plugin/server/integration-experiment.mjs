import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// Plugin-owned configuration is read at each explicit boundary by all three
// processes. Changing the switch never requires restarting the Paseo host.
export const INTEGRATION_EXPERIMENT_ENV = 'WORKBENCH_EXPERIMENTAL_INTEGRATION';
export function integrationExperimentSettingsPath(env = process.env) {
  return env.PASEO_HOME ? join(resolve(env.PASEO_HOME), 'workspace-workbench', 'experiments.json') : undefined;
}
export function integrationExperimentEnabled(env = process.env) {
  const path = integrationExperimentSettingsPath(env);
  if (path) {
    let fd;
    try {
      fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 4096) return false;
      const settings = JSON.parse(readFileSync(fd, 'utf8'));
      return settings?.version === 1 && settings.workspaceIntegration === true;
    } catch (error) {
      // A missing opt-in file retains the existing environment-variable option.
      // Invalid/unreadable configuration fails closed, including when env=1.
      if (error?.code !== 'ENOENT') return false;
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  return env[INTEGRATION_EXPERIMENT_ENV] === '1';
}
