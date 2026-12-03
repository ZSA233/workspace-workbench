import type {ArchiveAsset, ArchiveMessage} from './topics.ts';
import {messageText} from './topic-presentation.ts';

export type MessagePart = {key:string; sender:string; senderId?:string; createdAt?:number; text:string; assetIds:string[]};
export type ForwardedPart = MessagePart & {children:ForwardedPart[]};
export type QuotedPart = MessagePart & {state:'ready'|'unavailable'; truncated:boolean; captured:boolean};
export type MessageContent = {body:string; forwarded:ForwardedPart[]; quote?:QuotedPart; incomplete:boolean};
type RecordValue = Record<string,unknown>;
const record=(value:unknown):RecordValue=>value&&typeof value==='object'&&!Array.isArray(value)?value as RecordValue:{};
const string=(value:unknown)=>typeof value==='string'?value:'';
function author(value:unknown){const item=record(value);return string(value)||string(item.displayName)||string(item.name)||'未知作者';}
function timestamp(value:unknown):number|undefined {
  if(typeof value==='number'&&Number.isFinite(value)&&value>0)return value;
  if(typeof value!=='string'||!value)return;
  const number=Number(value),parsed=Number.isFinite(number)&&number>0?number:Date.parse(value);
  return Number.isFinite(parsed)&&parsed>0?parsed:undefined;
}
export function hasForwardedContent(message:ArchiveMessage){
  return [record(message.raw).forwarded,record(message.resourcePresentation).forwarded].some(items=>Array.isArray(items)&&items.length>0);
}
export function looksForwarded(message:ArchiveMessage){
  return hasForwardedContent(message)||/(?:的聊天记录|群聊的聊天记录|\[合并转发(?:消息)?\])/.test(message.text||'')||message.assets.some(asset=>asset.resourceRole==='forwarded');
}
/** Registered asset IDs plus native child ownership are the proof. Raw download
 * arguments are only compared here; they are never executed or sent to Agents. */
export function deriveMessageContent(message:ArchiveMessage):MessageContent {
  const assets=message.assets||[];let remaining=200,incomplete=false;
  const visit=(parent:RecordValue,path:number[],depth:number):ForwardedPart[]=>{
    if(!Array.isArray(parent.forwarded))return [];
    if(depth>=8){incomplete ||= parent.forwarded.length>0;return [];}
    const result:ForwardedPart[]=[];
    for(const [index,value]of parent.forwarded.entries()){
      if(remaining<=0){incomplete=true;break;}
      const child=record(value);
      if(!string(child.messageId)||!string(child.conversationId)||typeof child.text!=='string'){incomplete=true;continue;}
      remaining--;
      const refs=Array.isArray(child.resourceRefs)?child.resourceRefs.map(record):[];
      const own=assets.filter(asset=>asset.role!=='quote'&&refs.some(ref=>{
        const args=record(record(ref.download).arguments);
        return (asset.resourceId||asset.sourceId)===ref.resourceId&&(!asset.resourceType||asset.resourceType===ref.type)&&
          asset.resourceMessageId===child.messageId&&asset.resourceConversationId===child.conversationId&&
          args['message-id']===child.messageId&&args['open-conversation-id']===child.conversationId;
      }));
      if(refs.length>own.length)incomplete=true;
      const route=[...path,index];
      result.push({key:'forwarded:'+route.join('/'),sender:author(child.sender),senderId:string(child.senderId)||string(record(child.sender).id)||undefined,
        createdAt:timestamp(child.createTime??child.createdAt),
        text:messageText({text:child.text,assets:own.length?own:refs.length?[{id:'',name:'',state:'missing'}]:[]}),
        assetIds:own.map(asset=>asset.id),children:visit(child,route,depth+1)});
    }
    return result;
  };
  const raw=record(message.resourcePresentation),native=Array.isArray(raw.forwarded)&&raw.forwarded.length?raw:record(message.raw);
  const forwarded=visit(native,[],0);
  if(looksForwarded(message)&&!forwarded.length)incomplete=true;
  const preview=record(message.replyPreview);
  const sameScope=(!preview.sourceId||preview.sourceId===message.sourceId)&&(!preview.channelId||preview.channelId===message.channelId)&&
    (!preview.sourceAccountId||preview.sourceAccountId===message.sourceAccountId);
  const quoted=record(message.quote),quoteScope=(!quoted.sourceId||quoted.sourceId===message.sourceId)&&(!quoted.channelId||quoted.channelId===message.channelId)&&
    (!quoted.sourceAccountId||quoted.sourceAccountId===message.sourceAccountId);
  const hasQuote=Boolean(message.replyTo||Object.keys(preview).length||quoteScope&&(quoted.messageId||quoted.archiveId));
  const ready=preview.state==='ready'&&sameScope;
  const image=record(preview.asset);
  const quote:QuotedPart|undefined=hasQuote?{key:'quote',sender:ready?author(preview.sender):'未知作者',
    createdAt:timestamp(preview.createdAt)||timestamp([string(preview.day),string(preview.time)].join('T')),
    text:ready?string(preview.textPreview):'',state:ready?'ready':'unavailable',truncated:ready&&preview.textTruncated===true,captured:ready&&preview.captured===true,
    assetIds:ready&&string(image.id)?assets.filter(asset=>asset.id===image.id&&asset.role==='quote').map(asset=>asset.id):[]}:undefined;
  let body=messageText(message);
  // The transport's flattened digest repeats these same children. Only hide a
  // recognized forward heading once the actual tree has been recovered.
  if(forwarded.length&&/^(?:(?:.+的)?聊天记录|群聊的聊天记录|\[合并转发(?:消息)?\])(?:\s|$)/.test(body.trim()))body='';
  return {body,forwarded,...(quote?{quote}:{}),incomplete};
}
export const messageContent=(message:ArchiveMessage)=>message.workbenchContent||deriveMessageContent(message);
export function flattenForwarded(parts:ForwardedPart[]):ForwardedPart[]{return parts.flatMap(part=>[part,...flattenForwarded(part.children)]);}
export function messagePartKeys(message:ArchiveMessage){
  const content=messageContent(message);
  return [...(content.body?['body']:[]),...(content.quote?['quote']:[]),...flattenForwarded(content.forwarded).map(part=>part.key)];
}
export function partKeys(message:ArchiveMessage,key?:string){
  const keys=messagePartKeys(message);
  return key?keys.filter(item=>item===key||key.startsWith('forwarded:')&&item.startsWith(key+'/')):keys;
}
export function partAssetIds(message:ArchiveMessage,keys:string[]){
  const content=messageContent(message),children=flattenForwarded(content.forwarded),nested=new Set(children.flatMap(part=>part.assetIds));
  return [...new Set([
    ...(keys.includes('body')?message.assets.filter(asset=>asset.kind!=='avatar'&&asset.role!=='quote'&&!nested.has(asset.id)).map(asset=>asset.id):[]),
    ...(keys.includes('quote')?content.quote?.assetIds||[]:[]),...children.filter(part=>keys.includes(part.key)).flatMap(part=>part.assetIds),
  ])];
}
export function selectableMessageAssets(message:ArchiveMessage):ArchiveAsset[]{
  const quote=new Set(messageContent(message).quote?.assetIds||[]);
  return message.assets.filter(asset=>asset.kind!=='avatar'&&(asset.role!=='quote'||quote.has(asset.id)));
}
export function selectedMessageContent(message:ArchiveMessage,parts:string[]|undefined,assetIds:string[]=[],includeText=true,editedText?:string):MessageContent{
  const content=messageContent(message),chosen=new Set(includeText?parts||messagePartKeys(message):[]),assets=new Set(assetIds);
  if(includeText&&editedText!==undefined)chosen.add('body');
  const visit=(items:ForwardedPart[]):ForwardedPart[]=>items.flatMap(item=>{
    const children=visit(item.children),own=item.assetIds.filter(id=>assets.has(id)),selected=chosen.has(item.key);
    return selected||children.length||own.length?[{...item,text:selected?item.text:'',assetIds:own,children}]:[];
  });
  const quote=content.quote,quoteAssets=quote?.assetIds.filter(id=>assets.has(id))||[];
  return {body:chosen.has('body')?(editedText??content.body):'',forwarded:visit(content.forwarded),incomplete:includeText&&content.incomplete,
    ...(quote&&(chosen.has('quote')||quoteAssets.length)?{quote:{...quote,text:chosen.has('quote')?quote.text:'',assetIds:quoteAssets}}:{})};
}
