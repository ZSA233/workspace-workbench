import { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useRpc } from '@getpaseo/plugin/client';
import { outboundRpc, type OutboundAvatar, type OutboundRecipient } from '../shared/outbound';
import { useWorkbenchLocale } from './i18n';

const colors=['#43658c','#745383','#347462','#955c38'];
function directoryAvatar(value?:string){
 if(!value)return '';
 try{const url=new URL(value);return url.protocol==='https:'&&url.host==='static.dingtalk.com'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname.startsWith('/media/')?url.href:'';}catch{return '';}
}

export function OutboundRecipientAvatar({recipient,project,revision,sourceId,size=40}:{recipient:OutboundRecipient;project:string;revision?:number;sourceId:string;size?:number}){
 const rpc=useRpc(outboundRpc),[failed,setFailed]=useState(''),remote=directoryAvatar(recipient.avatarUrl),zh=useWorkbenchLocale()==='zh-CN';
 const photo=useQuery({queryKey:['workbench-outbound-avatar',project,revision,sourceId,recipient.avatarAssetId],enabled:!!revision&&!!sourceId&&!!recipient.avatarAssetId&&!remote,retry:false,staleTime:5*60*1000,
  queryFn:async()=>{const result=await rpc({projectConfig:project,connectionRevision:revision,request:{action:'avatar',sourceId,assetId:recipient.avatarAssetId!}});if(!result.ok)throw Error(result.error);return result.result as OutboundAvatar;},
 });
 const cached=photo.data&&['image/png','image/jpeg','image/gif','image/webp'].includes(photo.data.mimeType)?'data:'+photo.data.mimeType+';base64,'+photo.data.base64:'';
 const uri=remote||cached,borderRadius=recipient.kind==='group'?Math.round(size/4):size/2;
 const initial=Array.from(recipient.name.trim()||'?').slice(0,2).join('');
 let hash=0;for(const char of recipient.id)hash=(hash+char.charCodeAt(0))%colors.length;
 return <View style={{width:size,height:size,borderRadius,flexShrink:0,overflow:'hidden',alignItems:'center',justifyContent:'center',backgroundColor:colors[hash]}}>
  {uri&&failed!==uri?<Image key={uri} source={{uri}} accessibilityLabel={recipient.name+(zh?'头像':' avatar')} resizeMode="cover" onError={()=>setFailed(uri)} style={{width:size,height:size}}/>:<Text accessibilityLabel={recipient.name+(zh?'默认头像':' default avatar')} style={{color:'#fff',fontSize:Math.round(size*.32),fontWeight:'600'}}>{initial}</Text>}
 </View>;
}
