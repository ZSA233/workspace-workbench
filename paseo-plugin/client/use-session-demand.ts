import {useCallback,useEffect,useRef,useState} from 'react';
import {useRpc} from '@getpaseo/plugin/client';
import {useQueryClient} from '@tanstack/react-query';
import {organizerRpc} from '../shared/organizer';
import {useRefreshOnForeground} from './foreground-refresh';

/** The visible host session only. Off and unknown sessions stop before Git. */
export function useSessionDemand(projectConfig:string,targetId:string,enabled:boolean){
 const rpc=useRpc(organizerRpc),cache=useQueryClient(),latest=useRef(rpc);latest.current=rpc;
 const owner=useRef<string|undefined>(undefined),serial=useRef(0),last=useRef(0);
 const [pending,setPending]=useState(false),[failed,setFailed]=useState(false);
 const release=useCallback((requestId:string|undefined)=>{if(requestId)void latest.current({projectConfig,request:{action:'session.observe',targetId,requestId,active:false}}).catch(()=>{});},[projectConfig,targetId]);
 const refresh=useCallback(async(trigger:'open'|'focus'|'manual'='manual')=>{
  if(!enabled||!targetId||owner.current&&Date.now()-last.current<1500)return;
  const token=++serial.current,old=owner.current,requestId='focus-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);owner.current=requestId;last.current=Date.now();setPending(true);setFailed(false);
  try{const response=await latest.current({projectConfig,io:{source:'sessions',trigger},request:{action:'session.observe',targetId,requestId}});if(token!==serial.current)return;if(!response.ok)throw Error(response.error);void cache.invalidateQueries({queryKey:['workbench-organizer',projectConfig,targetId]});void cache.invalidateQueries({queryKey:['workbench-organizer-status',projectConfig]});}
  catch{if(token===serial.current)setFailed(true);}
  finally{release(old);if(token===serial.current)setPending(false);}
 },[projectConfig,targetId,enabled,cache,release]);
 useEffect(()=>{if(enabled)void refresh('open');return()=>{serial.current++;release(owner.current);owner.current=undefined;setPending(false);setFailed(false);};},[refresh,release,enabled]);
 useRefreshOnForeground(enabled,()=>{void refresh('focus');});
 return{pending,failed,refresh};
}
