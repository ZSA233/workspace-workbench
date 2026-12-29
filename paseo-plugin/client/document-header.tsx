import {useMemo,useRef,useState,type ReactNode} from 'react';
import {Pressable,Text,View} from 'react-native';
import {Icon,ScrollView} from './native-components';
import {useWorkbenchLocale} from './i18n';
import {activateDocument,backToFiles,closeDocument,documentKey,type DocumentSelection} from './document-store';
import {EditorTab,TabContextMenu,type TabMenuTarget} from './components/editor-tab';
import {ComparisonPopover,type PopoverAnchor} from './components/comparison-popover';
import {controlTitle} from './components/control-title';
import {PreviewAction} from './preview-action';
import type {MarkdownHeading} from './markdown-model';
import {touchInput} from './input-mode';
import {documentTabLabels} from './document-tab-labels';
import {workbenchTones} from './theme';

type Props={
  selection:DocumentSelection;selections:DocumentSelection[];theme:any;downloadDisabled:boolean;
  onDownload():void;menu(close:()=>void):ReactNode;
  native?:{back?():void;external?:boolean};modeAction?:{label:string;run():void};
  searching:boolean;headings?:MarkdownHeading[];jump(anchor:string):void;find?:()=>void;
};

function DocumentTabs({selection,selections,theme}:Pick<Props,'selection'|'selections'|'theme'>){
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,scroll=useRef<any>(null);
  const labels=useMemo(()=>documentTabLabels(selections),[selections]);
  const [compact,setCompact]=useState(false);
  const layouts=useRef(new Map<string,{x:number;width:number}>()),viewport=useRef(0),active=documentKey(selection);
  const [tabMenu,setTabMenu]=useState<TabMenuTarget|null>(null),[limit,setLimit]=useState(160);
  const menuSelection=tabMenu?selections.find(s=>documentKey(s)===tabMenu.key):undefined;
  const reveal=()=>{
    const item=layouts.current.get(active);
    if(item&&viewport.current)scroll.current?.scrollTo?.({x:Math.max(0,item.x+item.width-viewport.current),animated:false});
  };
  return <>
    <ScrollView ref={scroll} horizontal testID="document-file-tabs" showsHorizontalScrollIndicator={false}
      style={{flex:1,minWidth:0}} contentContainerStyle={{height:39,alignItems:'stretch'}}
      onLayout={event=>{
        viewport.current=event.nativeEvent.layout.width;
        setCompact(touchInput()&&viewport.current<420);
        setLimit(Math.max(44,Math.min(160,viewport.current-28)));reveal();
      }}>
      {selections.map((s,index)=>{
        const key=documentKey(s),{name,hint}=labels[index],title=s.workspaceName+' / '+s.path;
        const closeVisible=!compact||active===key;
        const suffix=name.match(/\.([a-z0-9]{1,8})$/i)?.[0];
        const extension=suffix&&name.length>suffix.length?suffix:'';
        return <EditorTab key={key} tabKey={key} onClose={()=>closeDocument(s)} onMenu={setTabMenu}
          onLayout={event=>{layouts.current.set(key,event.nativeEvent.layout);if(key===active)reveal();}}
          style={{height:39,flexShrink:0,flexDirection:'row',alignItems:'center',backgroundColor:key===active?c.surface2:c.surface0}}>
          {openMenu=><>
            <Pressable ref={controlTitle(title)} accessibilityRole="tab" accessibilityLabel={hint?name+' · '+hint:name} accessibilityHint={title}
              accessibilityState={{selected:key===active}} onPress={()=>activateDocument(s)} onLongPress={openMenu}
              style={{height:39,flexDirection:'row',alignItems:'center',paddingLeft:12,paddingRight:closeVisible?8:12,maxWidth:limit}}>
              <Text numberOfLines={1} style={{flexShrink:1,minWidth:0,color:c.foreground,fontSize:12}}>
                {name.slice(0,name.length-extension.length)}
              </Text>
              {extension?<Text style={{color:c.foreground,fontSize:12}}>{extension}</Text>:null}
              {hint?<Text numberOfLines={1} ellipsizeMode="head" style={{maxWidth:'45%',fontSize:11,color:c.foregroundMuted}}> · {hint}</Text>:null}
            </Pressable>
            {closeVisible?<Pressable accessibilityRole="button" accessibilityLabel={(zh?'关闭 ':'Close ')+s.path}
              onPress={()=>closeDocument(s)} style={{height:39,width:28,alignItems:'center',justifyContent:'center'}}>
              <Icon name="X" size={12} color={c.foregroundMuted}/>
            </Pressable>:null}
          </>}
        </EditorTab>;
      })}
    </ScrollView>
    {tabMenu&&menuSelection?<TabContextMenu target={tabMenu} keys={selections.map(documentKey)}
      label={menuSelection.path.split('/').at(-1)||menuSelection.path} description={menuSelection.workspaceName+' / '+menuSelection.path}
      theme={theme} onClose={()=>setTabMenu(null)} onAction={mode=>closeDocument(menuSelection,mode)}/>:null}
  </>;
}

/** File and native session readers share one fixed row and a single popover. */
export function DocumentHeader(props:Props){
  const {selection,theme,native,modeAction,headings,find}=props;
  const zh=useWorkbenchLocale()==='zh-CN',c=theme.colors,tones=workbenchTones(c);
  const root=useRef<any>(null),more=useRef<any>(null),contents=useRef<any>(null);
  const [popup,setPopup]=useState<{anchor:PopoverAnchor;outline:boolean;bounds:{x:number;width:number}}>();
  const close=()=>setPopup(undefined);
  const open=(outline=false)=>{
    const trigger=outline?contents:more;
    root.current?.measureInWindow?.((x:number,_y:number,width:number)=>{
      const bounds={x,width};
      trigger.current?.measureInWindow?.((x:number,y:number,width:number,height:number)=>
        setPopup({anchor:{x,y,width,height},bounds,outline}));
    });
  };
  const outlineLabel=zh?'目录':'Contents',fileLabel=zh?'文件操作':'File actions';
  const back=native?native.back:()=>backToFiles(selection);
  return <>
    <View ref={root} testID="document-header" style={{height:40,flexShrink:0,flexDirection:'row',alignItems:'center',
      borderBottomWidth:1,borderColor:c.border,backgroundColor:c.surface0}}>
      {back?<PreviewAction colors={c} width={40} label={native?zh?'返回':'Back':zh?'返回文件':'Back to files'} icon="ArrowLeft" onPress={back}/>:null}
      {native?<Text selectable numberOfLines={1} style={{flex:1,minWidth:0,paddingHorizontal:10,color:c.foreground,fontSize:13}}>
        {selection.path.split('/').at(-1)}
      </Text>:<DocumentTabs selection={selection} selections={props.selections} theme={theme}/>}
      {headings&&headings.length>1?<View ref={contents}>
        <PreviewAction colors={c} icon="List" label={outlineLabel} active={!!popup?.outline} onPress={()=>open(true)}/>
      </View>:null}
      {find?<PreviewAction colors={c} icon="Search" active={props.searching} label={zh?'查找':'Find in loaded source'} onPress={find}/>:null}
      {native&&modeAction?<PreviewAction colors={c} label={modeAction.label} text={modeAction.label}
        width={zh?40:60} onPress={modeAction.run}/>:null}
      {native?.external?<View testID="external-preview-readonly" style={{flexDirection:'row',gap:4,alignItems:'center',paddingHorizontal:5}}>
        <Icon name="Lock" size={13} color={c.foregroundMuted}/>
        <Text style={{fontSize:12,color:c.foregroundMuted}}>{zh?'外部 · 只读':'External · Read only'}</Text>
      </View>:<PreviewAction colors={c} width={40} icon="Download" label={zh?'下载':'Download'}
        disabled={props.downloadDisabled} onPress={props.onDownload}/>}
      <View ref={more}>
        <PreviewAction colors={c} width={40} icon="Ellipsis" label={zh?'更多文件操作':'More file actions'} onPress={()=>open()}/>
      </View>
    </View>
    {popup?<ComparisonPopover title={popup.outline?outlineLabel:fileLabel} hideHeader={!popup.outline}
      testID={popup.outline?'markdown-outline':'document-actions-menu'} anchor={popup.anchor} bounds={popup.bounds}
      closeLabel={popup.outline?zh?'关闭目录':'Close contents':zh?'关闭文件菜单':'Dismiss file menu'}
      preferredWidth={popup.outline?310:260} onClose={close} theme={theme}>
      {popup.outline?headings?.map(h=>
        <Pressable key={h.anchor} accessibilityRole="button" accessibilityLabel={h.title}
          onPress={()=>{close();props.jump(h.anchor);}}
          style={({pressed,hovered}:any)=>({paddingVertical:9,paddingLeft:4+Math.max(0,h.depth-1)*12,paddingRight:4,
            minHeight:36,borderRadius:4,backgroundColor:pressed?tones.selected:hovered?tones.hover:undefined})}>
          <Text numberOfLines={2} style={{fontSize:13,fontWeight:h.depth===1?'600':'400',color:c.foreground}}>{h.title}</Text>
        </Pressable>):props.menu(close)}
    </ComparisonPopover>:null}
  </>;
}
