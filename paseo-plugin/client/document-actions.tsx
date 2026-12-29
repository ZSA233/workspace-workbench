import {useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {filePathTarget} from './file-paths';
import {FilePathActions} from './files-path-actions';
import {fileBytes} from './files-transfer-panel';
import {copyText,useToast} from './native-components';
import {PreviewAction} from './preview-action';
import type {useDisplaySettings} from './use-display-settings';
import type {ReaderState} from './document-reader';
import type {DocumentSelection} from './document-store';
import {workbenchTones} from './theme';

type Props={
  selection:DocumentSelection;theme:any;zh:boolean;state:ReaderState;display:ReturnType<typeof useDisplaySettings>;
  native:boolean;external:boolean;longLine:boolean;markdown:boolean;
  dimensions?:{version:string;width:number;height:number};
  close():void;reload():void;find?:()=>void;modeAction?:{label:string;run():void};
};

function sourceInfo(reason:string,zh:boolean){
  if(reason==='large_file'||reason==='syntax_budget')return zh?'大文件 · 分段源码':'Large file · Paged source';
  if(reason==='markdown_preview_limit')return zh?'排版超限 · 分段源码':'Preview limit · Paged source';
  if(reason==='unknown_language')return zh?'纯文本':'Plain text';
  return zh?'语法高亮暂不可用':'Highlighting unavailable';
}

export function DocumentActions(props:Props){
  const {selection:s,theme,zh,state,dimensions,display,find,modeAction,longLine,close}=props;
  const [information,setInformation]=useState(false),toast=useToast();
  const c=theme.colors,tones=workbenchTones(c),page=state.page;
  const detail={color:c.foregroundMuted,fontSize:12};
  const item=(label:string,press:()=>void,disabled=false,keep=false)=>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled}
      onPress={()=>{if(!keep)close();press();}}
      style={({pressed,hovered}:any)=>({minHeight:36,justifyContent:'center',paddingHorizontal:9,paddingVertical:8,
        opacity:disabled?.4:1,borderRadius:4,backgroundColor:pressed?tones.selected:hovered?tones.hover:'transparent'})}>
      <Text style={{color:c.foreground,fontSize:12}}>{label}</Text>
    </Pressable>;
  const metadata=[
    page?fileBytes(page.size):'…',page?.media?.mime??page?.encoding,
    dimensions&&dimensions.version===page?.version?dimensions.width+' × '+dimensions.height:undefined,
    page?.readOnly||props.external?(zh?'只读':'Read only'):undefined,
  ].filter(Boolean).join(' · ');
  const copy=()=>void copyText(state.text).then(
    ()=>toast.show(zh?'源码已复制':'Source copied'),
    ()=>toast.error(zh?'无法复制，请选择文字':'Select the text to copy it'),
  );
  return <>
    {modeAction&&!props.native?item(modeAction.label,modeAction.run):null}
    {find?<>
      {item(zh?'查找':'Find in loaded source',find)}
      {item(display.wrap||longLine?(zh?'不换行':'No wrap'):(zh?'自动换行':'Wrap'),()=>display.update({wrap:!display.wrap}),longLine,true)}
    </>:null}
    {find||props.markdown?<View style={{flexDirection:'row',alignItems:'center',paddingLeft:9}}>
      <Text style={{...detail,flex:1}}>{zh?'字号':'Font size'} · {display.fontSize}</Text>
      <PreviewAction colors={c} label={zh?'减小字号':'Decrease font size'} text="A−" disabled={display.fontSize<=12}
        onPress={()=>display.update({fontSize:Math.max(12,display.fontSize-2)})}/>
      <PreviewAction colors={c} label={zh?'增大字号':'Increase font size'} text="A+" disabled={display.fontSize>=18}
        onPress={()=>display.update({fontSize:Math.min(18,display.fontSize+2)})}/>
    </View>:null}
    {find&&!props.external?item(zh?'复制已加载源码':'Copy loaded source',copy,false,true):null}
    {find||props.markdown||modeAction&&!props.native?<View style={{height:1,backgroundColor:c.border}}/>:null}
    {!props.native?<FilePathActions paths={[filePathTarget(s.path,s.directory)]} theme={theme} zh={zh} layout="menu"/>:null}
    {item(zh?'刷新':'Refresh',props.reload,state.loading)}
    {item(zh?'文件信息':'File information',()=>setInformation(value=>!value),false,true)}
    {information?<View testID="document-file-information" style={{padding:9,gap:5,backgroundColor:c.surface0}}>
      <Text selectable style={{color:c.foreground,fontSize:12}}>{props.external?s.path.split('/').at(-1):s.path}</Text>
      {!props.native?<Text selectable style={detail}>{s.workspaceName}</Text>:null}
      <Text selectable style={detail}>{metadata}</Text>
      {state.reason?<Text style={detail}>{sourceInfo(state.reason,zh)}</Text>:null}
      {state.continuation||longLine?<Text style={detail}>{state.continuation?
        zh?'当前从长行中间继续':'Continuing a long line':zh?'超长行自动换行':'Long lines wrap automatically'}</Text>:null}
    </View>:null}
  </>;
}
