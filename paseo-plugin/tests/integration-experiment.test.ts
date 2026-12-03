import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { integrationExperimentEnabled, integrationExperimentSettingsPath } from '../server/integration-experiment.mjs';

test('plugin-owned switch changes live without replacing the host or changing its environment', () => {
  const home = mkdtempSync(join(tmpdir(), 'wb-experiment-setting-'));
  const env = { PASEO_HOME: home, WORKBENCH_EXPERIMENTAL_INTEGRATION: '1' }, path = integrationExperimentSettingsPath(env)!;
  try {
    assert.equal(integrationExperimentEnabled(env), true);
    mkdirSync(join(home, 'workspace-workbench'));
    writeFileSync(path, JSON.stringify({ version: 1, workspaceIntegration: false })); assert.equal(integrationExperimentEnabled(env), false);
    writeFileSync(path, JSON.stringify({ version: 1, workspaceIntegration: true })); assert.equal(integrationExperimentEnabled(env), true);
    assert.equal(env.WORKBENCH_EXPERIMENTAL_INTEGRATION, '1');
    for (const value of ['{invalid', '{}', '[]', '{"version":2,"workspaceIntegration":true}', '{"version":1,"workspaceIntegration":"true"}', ' '.repeat(4097)]) {
      writeFileSync(path, value); assert.equal(integrationExperimentEnabled(env), false);
    }
    rmSync(path); const outside = join(home, 'outside.json'); writeFileSync(outside, '{"version":1,"workspaceIntegration":true}'); symlinkSync(outside, path);
    assert.equal(integrationExperimentEnabled(env), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('explicit environments without a Paseo home keep strict opt-in and do not read normal plugin settings', () => {
  assert.equal(integrationExperimentEnabled({}), false);
  assert.equal(integrationExperimentEnabled({ WORKBENCH_EXPERIMENTAL_INTEGRATION: '1' }), true);
  assert.equal(integrationExperimentEnabled({ WORKBENCH_EXPERIMENTAL_INTEGRATION: 'true' }), false);
});
