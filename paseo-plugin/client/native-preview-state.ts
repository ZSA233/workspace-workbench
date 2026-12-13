import {useSyncExternalStore} from 'react';
import type {NativeFileTarget} from './native-file-state';
const selections=new Map<string,NativeFileTarget>(),listeners=new Set<()=>void>();
let opener:((target:NativeFileTarget)=>void)|undefined;
export function configureNativePreviewOpener(next:typeof opener){opener=next;return()=>{if(opener===next)opener=undefined;selections.clear();listeners.forEach(f=>f());};}
export function openNativePreview(target:NativeFileTarget){selections.set(JSON.stringify([target.serverId,target.workspaceId]),target);listeners.forEach(f=>f());opener?.(target);}
export function useNativePreview(serverId:string,workspaceId:string){return useSyncExternalStore(f=>{listeners.add(f);return()=>{listeners.delete(f);};},()=>selections.get(JSON.stringify([serverId,workspaceId])));}
