import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

export function buildId(paths) {
  const hash = createHash('sha256');
  for (const path of paths) {
    const bytes = readFileSync(new URL(path, import.meta.url));
    hash.update(path).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }
  return hash.digest('hex').slice(0, 16);
}

function sources(directory) {
  const files = [];
  for (const entry of readdirSync(new URL(directory, import.meta.url), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== 'node_modules' && /^[\w-]+$/.test(entry.name)) {
      files.push(...sources(directory + entry.name + '/'));
    } else if (entry.isFile() && /^[\w-]+(?:\.[\w-]+)*\.(ts|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(directory + entry.name);
    }
  }
  return files;
}

// Read the installed implementation once per worker generation. Splitting a
// backend module should not require editing a second list inside Service.
let backend;
export function backendBuildId() {
  return (backend ??= buildId(
    [
      ...sources('../server/backend/'),
      ...sources('../server/io/'),
      ...sources('./'),
      '../server/bounded-map.ts',
      '../server/event-loop-metrics.ts',
      '../server/html-preview-location.ts',
      '../server/integration-experiment.mjs',
      '../server/projects.ts',
    ].sort(),
  ));
}
