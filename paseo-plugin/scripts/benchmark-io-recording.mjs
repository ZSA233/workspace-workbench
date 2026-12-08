/** Short, opt-in cached-file benchmark. Never scans projects or changes a host.
 * Run with: node --experimental-strip-types scripts/benchmark-io-recording.mjs */
import {mkdtempSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {IoStore} from '../server/io/store.ts';
import {withIo} from '../server/io/context.ts';
import {statSync as measuredStat} from '../server/io/fs.ts';
const root=mkdtempSync(join(tmpdir(),'wb-io-benchmark-')),file=join(root,'sample');
const iterations=10000,rounds=7,results=[];
writeFileSync(file,'fixture');
function run(call){
    const cpu=process.cpuUsage(),start=performance.now();
    for(let i=0;i<iterations;i++)call(file);
    const elapsed=performance.now()-start,used=process.cpuUsage(cpu);
    return {wallMs:elapsed,cpuMs:(used.user+used.system)/1000};
}
try{
    for(let round=0;round<rounds;round++){
        const modes=round%2?['disabled','events','aggregate','native']:['native','aggregate','events','disabled'];
        for(const mode of modes){
            if(mode==='native'){for(let i=0;i<500;i++)statSync(file);results.push({round,mode,...run(statSync)});continue;}
            const store=new IoStore(join(root,round+'-'+mode+'.sqlite'));
            try{
                store.update({enabled:mode!=='disabled'});
                // The retained record-only API isolates the old per-event overhead.
                const sink=mode==='events'?{record:event=>store.record(event)}:store;
                const context={id:'one-finite-task',source:'files',project:'isolated-fixture',trigger:'task'};
                withIo(sink,context,()=>{for(let i=0;i<500;i++)measuredStat(file);});
                store.flush();
                const measured=withIo(sink,context,()=>run(measuredStat));
                const start=performance.now();store.flush();const flushMs=performance.now()-start;
                const snapshot=store.snapshot();
                if(snapshot.totals.actual!==(mode==='disabled'?0:iterations+500))throw Error('counter mismatch');
                results.push({round,mode,...measured,flushMs});
            }finally{store.close();}
        }
    }
    const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
    const summary=Object.fromEntries(['native','aggregate','events','disabled'].map(mode=>[mode,{
        wallMs:median(results.filter(r=>r.mode===mode).map(r=>r.wallMs)),
        cpuMs:median(results.filter(r=>r.mode===mode).map(r=>r.cpuMs)),
    }]));
    console.log(JSON.stringify({iterations,rounds,summary,results,note:'Cached-file microbenchmark, not whole-host CPU utilization or real disk throughput.'},null,2));
}finally{rmSync(root,{recursive:true,force:true});}
