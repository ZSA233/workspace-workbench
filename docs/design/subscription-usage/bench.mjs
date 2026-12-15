// Node 24. Synthetic data only. Temporary SQLite file, no connection to Paseo.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'usage-bench-'));
const path = join(dir, 'bench.db');
const db = new DatabaseSync(path);
try {
  db.exec(`CREATE TABLE hourly(project INT, h INT, workspace INT, session INT, tokens INT,
    PRIMARY KEY(project,h,workspace,session)) WITHOUT ROWID`);
  const insert = db.prepare('INSERT INTO hourly VALUES(?,?,?,?,?)');
  const start = performance.now();
  db.exec('BEGIN');
  for (let h = 0; h < 90*24; h++)
    for (let i = 0; i < 500; i++) insert.run(i%5,h,i%100,i,1000+i);
  db.exec('COMMIT');
  console.log({buildMs: performance.now()-start, bytes: statSync(path).size});
  for (const [group, hours, count] of [['h',24,100],['CAST(h/24 AS INT)',720,30],['workspace',720,30],['session',720,100]]) {
    const q = db.prepare(`SELECT ${group} AS bucket, sum(tokens) AS n FROM hourly
      WHERE project=0 AND h>=? AND h<? GROUP BY bucket ORDER BY n DESC`);
    const run = () => JSON.stringify(q.all(2160-hours,2160));
    const result = JSON.parse(run());
    assert.equal(result.reduce((s,r)=>s+r.n,0),124750*hours);
    const samples = Array.from({length:count},()=>{
      const t = performance.now();
      run();
      return performance.now()-t;
    }).sort((a,b)=>a-b);
    console.log({group,hours,count,p50:samples[Math.ceil(count*.5)-1],p95:samples[Math.ceil(count*.95)-1]});
  }
} finally {
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
