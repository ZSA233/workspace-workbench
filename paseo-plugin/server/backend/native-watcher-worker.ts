import * as watcher from '@parcel/watcher';
import {readdirSync} from '../io/fs.ts';

const subscriptions=new Map<string,watcher.AsyncSubscription>();
let checking=false,closing=false;
const send=(message:Record<string,unknown>)=>{if(process.connected)process.send?.(message);};
function descriptors(){
  if(checking||closing)return;checking=true;
  setImmediate(()=>{checking=false;if(closing)return;
    try{const count=readdirSync('/dev/fd').filter(fd=>/^\d+$/.test(fd)).length;send({kind:'descriptors',count});
      if(count>6144){closing=true;process.send?.({kind:'fatal',error:{code:'watcher_resource_budget',message:'Native watcher descriptor budget exceeded'}},()=>process.exit(0));}
    }catch{closing=true;process.send?.({kind:'fatal',error:{code:'watcher_resource_budget',message:'Native watcher descriptors unavailable'}},()=>process.exit(0));}
  });
}
process.on('message',async(message:any)=>{
  if(closing)return;
  const {requestId,watchId,action}=message;
  try{
    if(action==='subscribe'){
      const subscription=await watcher.subscribe(message.path,(error,events)=>{
        if(error)send({kind:'events',watchId,error:{code:'watcher_unavailable',message:error.message},events:[]});
        else for(let i=0;i<events.length;i+=256)send({kind:'events',watchId,events:events.slice(i,i+256)});
        if(error||events.some(event=>event.type==='create'||event.type==='delete'))descriptors();
      },{...message.options,backend:'kqueue'} as watcher.Options);
      if(closing){await subscription.unsubscribe();return;}subscriptions.set(watchId,subscription);descriptors();
    }else if(action==='unsubscribe'){
      const subscription=subscriptions.get(watchId);if(subscription){await subscription.unsubscribe();subscriptions.delete(watchId);}descriptors();
    }else throw Error('Unknown native watcher operation');
    send({kind:'reply',requestId});
  }catch(error){send({kind:'reply',requestId,error:{code:'watcher_unavailable',message:error instanceof Error?error.message:'Native watcher failed'}});descriptors();}
});
process.once('disconnect',()=>{closing=true;const timer=setTimeout(()=>process.exit(0),2000);timer.unref();void Promise.allSettled([...subscriptions.values()].map(s=>s.unsubscribe())).finally(()=>process.exit(0));});
