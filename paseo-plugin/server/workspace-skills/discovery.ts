import { spawn } from '../io/child-process.ts';
import { join, resolve } from 'node:path';
import type { SkillDiscovery } from '../../shared/workspace-skills.ts';
/** A separate, bounded local catalog probe; it never starts a model turn. */
export async function discoverCodexSkill(cwd:string,id:string):Promise<SkillDiscovery>{
  return new Promise(done=>{
    let settled=false,output='',errors='',initialized=false;
    const child=spawn('codex',['app-server'],{cwd,stdio:['pipe','pipe','pipe']});
    const finish=(result:SkillDiscovery)=>{if(settled)return;settled=true;clearTimeout(timer);child.stdin?.end();if(child.exitCode===null){child.kill('SIGTERM');setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},500).unref();}done({...result,checkedAt:Date.now()});};
    const timer=setTimeout(()=>finish({state:'failed',detail:'codex_skills_probe_timeout'}),8000);
    child.on('error',()=>finish({state:'unverified',detail:'codex_cli_unavailable'}));
    child.stderr?.on('data',chunk=>{errors+=String(chunk);if(errors.length>32768)finish({state:'failed',detail:'codex_probe_output_limit'});});
    child.on('exit',()=>finish({state:'failed',detail:'codex_skills_probe_exited'}));
    child.stdout?.on('data',chunk=>{
      output+=String(chunk);if(output.length>2*1024*1024){finish({state:'failed',detail:'codex_probe_output_limit'});return;}
      for(;;){const end=output.indexOf('\n');if(end<0)break;const line=output.slice(0,end);output=output.slice(end+1);let value:any;try{value=JSON.parse(line);}catch{continue;}
        if(value.id===1&&!initialized){if(value.error){finish({state:'failed',detail:'codex_initialize_failed'});return;}initialized=true;child.stdin?.write(JSON.stringify({method:'initialized'})+'\n'+JSON.stringify({id:2,method:'skills/list',params:{cwds:[cwd],forceReload:true}})+'\n');}
        if(value.id===2){if(value.error){finish({state:'unverified',detail:'codex_skills_list_unsupported'});return;}
          const entries=value.result?.data;if(!Array.isArray(entries)){finish({state:'unverified',detail:'codex_skills_response_unsupported'});return;}
          const entry=entries.find((item:any)=>resolve(item.cwd)===cwd),expected=join(cwd,'.agents','skills',id,'SKILL.md');
          const skill=entry?.skills?.find((item:any)=>item.name===id&&item.path===expected&&item.scope==='repo'&&item.enabled!==false);
          finish({state:skill?'discovered':entry?.errors?.length?'failed':'missing',...(entry?.errors?.length?{detail:'codex_skill_discovery_errors'}:{})});
        }
      }
    });
    child.stdin?.write(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'workbench-skills',version:'1.0.0'},capabilities:{}}})+'\n');
  });
}
