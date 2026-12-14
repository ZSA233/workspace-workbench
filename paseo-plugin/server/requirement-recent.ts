import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from './io/fs.ts';
import { requirementHash } from './requirement-copies.ts';
import { requirementTitle, type RequirementDetail, type RequirementSource } from '../shared/extensions/project-communications/requirements.ts';

// One replaceable first page per project. Never use this as a record source
// for selection, writes, materials or authorization.
const schema = z.object({
  key: z.string(),
  at: z.number().int(),
  items: z.array(z.object({ title: z.string().max(160), status: z.string().max(100) })).max(30),
});
export function recentRequirements(root: string, scope: string, source: RequirementSource) {
  const file = join(root, 'extensions', 'requirements-recent.json');
  const key = requirementHash(JSON.stringify(['current-v2', scope, source]));
  return {
    read() {
      try {
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 65536) return;
        const { key: saved, at, items } = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
        const age = Date.now() - at;
        if (saved === key && age >= 0 && age < 15 * 60_000 && items.length) return { at, items };
      } catch { /* A missing or damaged snapshot is a cache miss. */ }
    },
    save(rows: RequirementDetail[]) {
      const temporary = file + '.' + randomUUID();
      try {
        const items = rows.slice(0, 30).map((row) => ({
          title: requirementTitle(row).slice(0, 160), status: row.effectiveStatus.slice(0, 100),
        }));
        writeFileSync(temporary, JSON.stringify({ key, at: Date.now(), items }), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
      } catch {
        try { unlinkSync(temporary); } catch { /* The live list remains usable. */ }
      }
    },
  };
}
