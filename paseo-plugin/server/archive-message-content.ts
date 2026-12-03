import type {ArchiveAsset,ArchiveMessage} from '../shared/extensions/project-communications/topics.ts';
import {hasForwardedContent,looksForwarded} from '../shared/extensions/project-communications/message-parts.ts';

type Load=<T>(suffix:string)=>Promise<T>;
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
function sameVersion(left:ArchiveMessage,right:ArchiveMessage){
  return left.id===right.id&&left.version===right.version&&left.sourceId===right.sourceId&&left.channelId===right.channelId&&
    left.sourceAccountId===right.sourceAccountId&&(!left.archiveId||left.archiveId===right.archiveId);
}
/** Sparse topic projections are enriched from the exact saved content. A newer
 * edit must never replace the original the user is looking at. */
export async function enrichMessageContent(message:ArchiveMessage,load:Load):Promise<ArchiveMessage>{
  const forward=looksForwarded(message)&&!hasForwardedContent(message),reply=Boolean(message.replyTo&&!message.replyPreview);
  if(!forward&&!reply)return message;
  let original:ArchiveMessage|undefined;
  const path='messages/'+encodeURIComponent(message.id);
  try{
    const current=await load<ArchiveMessage>(path);
    if(sameVersion(message,current))original=current;
    else {
      let before:string|undefined;
      for(let page=0;page<3&&!original;page++){
        const versions=await load<{items:Array<{version:string;revisionId:string}>;hasMore?:boolean;next?:string}>(path+'/versions'+(before?'?before='+encodeURIComponent(before):''));
        const item=versions.items.find(item=>item.version===message.version);
        if(item){
          const saved=await load<{message:ArchiveMessage}>(path+'/versions/'+encodeURIComponent(item.revisionId));
          if(saved.message&&sameVersion(message,saved.message))original=saved.message;
          break;
        }
        if(!versions.hasMore||!versions.next||versions.next===before)break;
        before=versions.next;
      }
    }
  }catch{/* Keep the available original; missing detail never prevents selection. */}
  if(!original)return message;
  const byId=new Map((original.assets||[]).map(asset=>[asset.id,asset]));
  return {...message,...(forward?{raw:original.raw,resourcePresentation:original.resourcePresentation}:{}),
    ...(reply?{replyTo:original.replyTo,replyPreview:original.replyPreview}:{}),
    // Only append registered resources from this same message/version. Never
    // infer a child file from a URL, a filename or another account's record.
    assets:[...(message.assets||[]).map(asset=>({...asset,...byId.get(asset.id)})),
      ...(original.assets||[]).filter(asset=>!message.assets?.some(saved=>saved.id===asset.id))]};
}
export function quoteAssets(message:ArchiveMessage):ArchiveAsset[]{
  const preview=record(message.replyPreview),asset=record(preview.asset);
  if(preview.state!=='ready'||typeof preview.messageId!=='string'||!preview.messageId||
    preview.sourceId!==message.sourceId||preview.channelId!==message.channelId||preview.sourceAccountId!==message.sourceAccountId||
    typeof asset.id!=='string'||!asset.id||asset.messageId!==preview.messageId||asset.archiveId!==preview.archiveId)return [];
  return [{id:asset.id,name:typeof asset.name==='string'?asset.name:'引用附件',state:typeof asset.state==='string'?asset.state:'missing',
    mimeType:typeof asset.mimeType==='string'?asset.mimeType:undefined,kind:typeof asset.kind==='string'?asset.kind:undefined,role:'quote'}];
}
