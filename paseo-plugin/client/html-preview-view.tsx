import {createElement,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ActivityIndicator,Platform,Pressable,Text,View} from 'react-native';
import {useRpc} from '@getpaseo/plugin/client';
import {htmlPreviewRpc} from '../shared/html-preview-rpc';
import type {HtmlSource} from '../shared/html-preview';
import {readHtmlPreview,type HtmlCall} from './html-preview-reader';
import {htmlPreviewNotices} from './html-preview-notices';
import {observerAccent} from './theme';
import {Icon,ScrollView} from './native-components';
import {useWorkbenchLocale} from './i18n';

type Props={source:HtmlSource;version?:string;revision?:number;foreground:boolean;theme:any;onRefresh?():void;onStale?():Promise<void>;openSibling?(name:string):void};
export function HtmlPreviewView({source,version,revision=0,foreground,theme,onRefresh,onStale,openSibling}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,rpc=useRpc(htmlPreviewRpc),rpcRef=useRef(rpc);rpcRef.current=rpc;
  const key=JSON.stringify(source),target=useMemo(()=>JSON.parse(key) as HtmlSource,[key]);
  const call=useCallback<HtmlCall>(async operation=>{
    const response=await rpcRef.current({source:target,operation});
    if(!response.ok){
      const error=response.error, details=error?.details;
      const localized=zh&&error?.code==='html_preview_limit'&&details&&typeof details==='object'&&
        'messageZh' in details&&typeof details.messageZh==='string'?details.messageZh:undefined;
      throw Object.assign(Error(localized||error?.message||'HTML preview unavailable'),{code:error?.code});
    }
    return response.result;
  },[target,zh]);
  const [state,setState]=useState<{uri?:string;srcDoc?:string;warnings?:string[];links?:string[];error?:string;changed?:boolean;progress?:number}>({}),[retry,setRetry]=useState(0),[details,setDetails]=useState(false);
  const notices=htmlPreviewNotices(state.warnings??[],zh);
  useEffect(()=>{if(state.changed)void onStale?.();},[state.changed,onStale]);
  const handle=useRef<ReturnType<typeof readHtmlPreview>|undefined>(undefined);
  const frame=useRef<any>(null);
  useEffect(()=>{
    if(Platform.OS!=='web')return;let live=true;setState({});setDetails(false);
    const reading=readHtmlPreview(call,progress=>{if(live)setState({progress});},globalThis,version,{
      frame:()=>frame.current,
      failed:url=>{if(live)setState(old=>{
        const warning='Unavailable resource: '+url,warnings=old.warnings??[];
        return !old.uri||warnings.length>=100||warnings.includes(warning)?old:{...old,warnings:[...warnings,warning]};
      });},
    });handle.current=reading;
    void reading.result.then(value=>{if(live)setState(value);}).catch(error=>{if(live&&error.name!=='AbortError')setState({error:String(error.message),changed:['file_source_changed','workspace_instance_changed'].includes(error.code)});});
    const hide=()=>{reading.release();if(live)setState({error:zh?'页面已暂停，请刷新预览。':'Preview stopped. Refresh to resume.'});};
    const restore=(event:any)=>{if(event.persisted&&live)setRetry(v=>v+1);};
    const web=globalThis as any;web.addEventListener?.('pagehide',hide);web.addEventListener?.('pageshow',restore);
    return()=>{live=false;reading.release();if(handle.current===reading)handle.current=undefined;web.removeEventListener?.('pagehide',hide);web.removeEventListener?.('pageshow',restore);};
  },[call,version,revision,retry,zh]);
  useEffect(()=>{
    if(!foreground||!state.uri)return;let live=true;const timer=setInterval(()=>{void handle.current?.validate().catch(error=>{if(!live)return;handle.current?.release();setState({error:String(error.message),changed:['file_source_changed','workspace_instance_changed','workspace_not_found'].includes(error.code)});});},5000);
    return()=>{live=false;clearInterval(timer);};
  },[foreground,state.uri]);
  const button=(label:string,press:()=>void)=><Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press} style={{padding:9}}><Text style={{fontSize:12,color:observerAccent(theme)}}>{label}</Text></Pressable>;
  return <View testID="html-page-preview" style={{flex:1,minHeight:0}}>
    {Platform.OS!=='web'?<Text style={{padding:12,color:c.foregroundMuted}}>{zh?'请在电脑、手机 Web UI 或 Pocket 中预览页面；此客户端可查看源码。':'Use desktop/mobile Web UI or Pocket for page preview. Source remains available here.'}</Text>:state.error?<View testID="html-preview-error" style={{padding:12,gap:8}}><Text selectable style={{color:c.statusWarning,fontSize:12}}>{state.changed?(zh?'HTML 或关联资源已变化，请刷新查看新版本。':'HTML or a linked resource changed. Refresh to preview the new version.'):state.error}</Text>{button(zh?'重新加载页面':'Reload page preview',()=>onRefresh?onRefresh():setRetry(v=>v+1))}</View>:!state.uri?<View style={{padding:16,gap:8}}><ActivityIndicator color={c.accent}/><Text style={{color:c.foregroundMuted,fontSize:12}}>{zh?'正在加载页面':'Loading page'}{state.progress?` · ${Math.ceil(state.progress/1024)} KiB`:''}</Text>{button(zh?'取消加载':'Cancel loading',()=>{handle.current?.release();setState({error:zh?'已取消页面加载。':'Page loading cancelled.'});})}</View>:<>
      {notices.title?<View style={{borderBottomWidth:1,borderColor:c.border}}>
        <Pressable accessibilityRole="button" accessibilityLabel={notices.title} accessibilityState={{expanded:details}}
          onPress={()=>setDetails(v=>!v)} style={{minHeight:38,flexDirection:'row',gap:7,paddingHorizontal:10,alignItems:'center'}}>
          <Icon name="Info" color={c.foregroundMuted} size={15}/>
          <Text style={{flex:1,color:c.foreground,fontSize:12}}>{notices.title}</Text>
          <Icon name={details?'ChevronUp':'ChevronDown'} color={c.foregroundMuted} size={15}/>
        </Pressable>
        {details?<ScrollView style={{maxHeight:150}} contentContainerStyle={{paddingHorizontal:9,paddingBottom:8,gap:4}}>
          <Text testID="html-preview-warnings" selectable style={{color:c.foregroundMuted,fontSize:12}}>{notices.detail}</Text>
          {openSibling&&state.links?.length?<View>
            <Text style={{color:c.foregroundMuted,fontSize:12}}>{zh?'可单独打开同目录的页面，不传递链接参数。':'Open a page in this folder without link parameters.'}</Text>
            {state.links.map(name=>{
              const label=zh?'打开 '+name:'Open '+name;
              return <Pressable key={name} accessibilityRole="button" accessibilityLabel={label} onPress={()=>openSibling(name)} style={{paddingVertical:10}}>
                <Text style={{color:observerAccent(theme),fontSize:13}}>{label}</Text>
              </Pressable>;
            })}
          </View>:null}
        </ScrollView>:null}
      </View>:null}
      {createElement('iframe',{ref:frame,'data-testid':'html-preview-frame',title:zh?'HTML 页面预览':'HTML page preview',src:state.srcDoc?undefined:state.uri,srcDoc:state.srcDoc,sandbox:'allow-scripts',referrerPolicy:'no-referrer',style:{flex:'1 1 0%',width:'100%',height:'100%',minHeight:0,border:0,background:'#fff'}},null)}
    </>}
  </View>;
}
