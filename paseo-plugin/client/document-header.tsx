import {useRef,useState,type ReactNode} from 'react';
import {Platform,Pressable,Text,View} from 'react-native';
import {Icon,ScrollView} from './native-components';
import {useWorkbenchLocale} from './i18n';
import {activateDocument,backToFiles,closeDocument,documentKey,type DocumentSelection} from './document-store';
import {EditorTab,TabContextMenu,type TabMenuTarget} from './components/editor-tab';
import {ComparisonPopover,type PopoverAnchor} from './components/comparison-popover';

type Props={selection:DocumentSelection;selections:DocumentSelection[];theme:any;downloadDisabled:boolean;onDownload():void;onMenuOpen():void;menu(close:()=>void):ReactNode};
/** One 40px row: scrolling filenames between fixed navigation and file actions. */
export function DocumentHeader({selection,selections,theme,downloadDisabled,onDownload,onMenuOpen,menu}:Props){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,more=useRef<any>(null),root=useRef<any>(null),scroll=useRef<any>(null);
  const layouts=useRef(new Map<string,{x:number;width:number}>()),viewport=useRef(0),active=documentKey(selection);
  const [tabMenu,setTabMenu]=useState<TabMenuTarget|null>(null),[anchor,setAnchor]=useState<PopoverAnchor|null>(null),[bounds,setBounds]=useState<{x:number;width:number}>();
  const menuSelection=tabMenu?selections.find(s=>documentKey(s)===tabMenu.key):undefined;
  const reveal=()=>{const item=layouts.current.get(active);if(item&&viewport.current)scroll.current?.scrollTo?.({x:Math.max(0,item.x+item.width-viewport.current),animated:false});};
  const close=()=>setAnchor(null);
  const openMore=()=>{onMenuOpen();root.current?.measureInWindow?.((x:number,y:number,width:number,height:number)=>setBounds({x,width}));more.current?.measureInWindow?.((x:number,y:number,width:number,height:number)=>setAnchor({x,y,width,height}));};
  const action=(label:string,icon:string,onPress:()=>void,disabled=false)=><Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled} onPress={onPress} {...(Platform.OS==='web'?{title:label}:{})} style={{width:40,height:39,flexShrink:0,alignItems:'center',justifyContent:'center',opacity:disabled?.4:1}}><Icon name={icon} size={18} color={c.foreground}/></Pressable>;
  return <>
    <View ref={root} testID="document-header" style={{height:40,flexShrink:0,flexDirection:'row',alignItems:'center',borderBottomWidth:1,borderColor:c.border,backgroundColor:c.surface0}}>
      {action(zh?'返回文件':'Back to files','ArrowLeft',()=>backToFiles(selection))}
      <ScrollView ref={scroll} horizontal testID="document-file-tabs" showsHorizontalScrollIndicator={false} style={{flex:1,minWidth:0}} contentContainerStyle={{height:39,alignItems:'stretch'}} onLayout={event=>{viewport.current=event.nativeEvent.layout.width;reveal();}}>
        {selections.map(s=><EditorTab key={documentKey(s)} tabKey={documentKey(s)} onClose={()=>closeDocument(s)} onMenu={setTabMenu} onLayout={event=>{layouts.current.set(documentKey(s),event.nativeEvent.layout);if(documentKey(s)===active)reveal();}} style={{height:39,flexShrink:0,flexDirection:'row',alignItems:'center',backgroundColor:s===selection?c.surface2:c.surface0}}>{openMenu=><>
          <Pressable accessibilityRole="tab" accessibilityLabel={s.path.split('/').at(-1)} accessibilityState={{selected:s===selection}} onPress={()=>activateDocument(s)} onLongPress={openMenu} {...(Platform.OS==='web'?{title:`${s.workspaceName} / ${s.path}`,'aria-selected':s===selection}:{})} style={{height:39,justifyContent:'center',paddingLeft:12,paddingRight:8,maxWidth:160}}><Text numberOfLines={1} style={{color:c.foreground,fontSize:12}}>{s.path.split('/').at(-1)}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`${zh?'关闭':'Close'} ${s.path}`} onPress={()=>closeDocument(s)} style={{height:39,width:28,alignItems:'center',justifyContent:'center'}}><Icon name="X" size={12} color={c.foregroundMuted}/></Pressable>
        </>}</EditorTab>)}
      </ScrollView>
      {action(zh?'下载':'Download','Download',onDownload,downloadDisabled)}
      <View ref={more}>{action(zh?'更多文件操作':'More file actions','Ellipsis',openMore)}</View>
    </View>
    {anchor?<ComparisonPopover title={zh?'文件操作':'File actions'} hideHeader testID="document-actions-menu" closeLabel={zh?'关闭文件菜单':'Dismiss file menu'} anchor={anchor} bounds={bounds} preferredWidth={260} onClose={close} theme={theme}>{menu(close)}</ComparisonPopover>:null}
    {tabMenu&&menuSelection?<TabContextMenu target={tabMenu} keys={selections.map(documentKey)} label={menuSelection.path.split('/').at(-1)||menuSelection.path} description={`${menuSelection.workspaceName} / ${menuSelection.path}`} theme={theme} onClose={()=>setTabMenu(null)} onAction={mode=>closeDocument(menuSelection,mode)}/>:null}
  </>;
}
