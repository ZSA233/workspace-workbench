import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ReviewDispatch} from '../server/review/dispatch.ts';

test('Reviewer cancellation discovers the current host without any stdio bridge configuration', () => {
  const home=mkdtempSync(join(tmpdir(),'wb-review-host-')), previous=process.env.PASEO_HOME;
  process.env.PASEO_HOME=home;
  writeFileSync(join(home,'paseo.pid'),JSON.stringify({listen:'127.0.0.1:12345'}));
  let config:any={};
  const dispatch=new ReviewDispatch({settings:{projectConfigRaw:()=>config}} as any);
  try {
    assert.equal(dispatch.cancellationEndpoint(),'ws://127.0.0.1:12345/ws');
    writeFileSync(join(home,'paseo.pid'),JSON.stringify({listen:'127.0.0.1:12346'}));
    assert.equal(dispatch.cancellationEndpoint(),'ws://127.0.0.1:12346/ws','a replaced host is resolved again');
    config={agent:{bridge:{endpoint:'127.0.0.1:12347'}}};
    assert.equal(dispatch.cancellationEndpoint(),'ws://127.0.0.1:12347/ws','an explicit host does not need a script');
    config={agent:{bridge:{endpoint:'auto'}}};
    assert.equal(dispatch.cancellationEndpoint(),'ws://127.0.0.1:12346/ws');
  } finally {
    if(previous===undefined)delete process.env.PASEO_HOME;else process.env.PASEO_HOME=previous;
    rmSync(home,{recursive:true,force:true});
  }
});

test('an invalid explicit cancellation endpoint cannot silently fall back to a different host', () => {
  for(const endpoint of ['',null,123,'not a host']) {
    const dispatch=new ReviewDispatch({settings:{projectConfigRaw:()=>({agent:{bridge:{endpoint}}})}} as any);
    assert.throws(()=>dispatch.cancellationEndpoint());
  }
});
