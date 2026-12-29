import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Platform,View} from 'react-native';
import {FlatList,ScrollView} from './native-components';
import {sourceLayout} from './source-layout';
import {useDiffMeasurements} from './use-diff-measurements';
import {DocumentSearch} from './document-search';
import {findSourceMatches} from './source-search';
import {DocumentGutterStyle,DocumentLineNumber} from './document-source-gutter';
import {useDocumentCodeCopy} from './use-document-code-copy';
import {HighlightedCode} from './syntax';
import {workbenchTones} from './theme';
import type {DocumentReader,ReaderState} from './document-reader';

type Props={
  reader:DocumentReader;state:ReaderState;path:string;lines:string[];theme:any;zh:boolean;
  wrap:boolean;fontSize:number;maxLength:number;nativeHtml:boolean;foreground:boolean;
  searching:boolean;closeSearch():void;
};

// Keep even a match far to the right or deep inside one wrapped line visible.
// Read the actual span boundaries so tabs, CJK and syntax tokens stay accurate.
function revealColumn(area:any,line:number,start:number){
  const node=area?.querySelector?.('[data-document-line-number="'+line+'"]')?.nextElementSibling;
  if(!node)return false;
  const doc=node.ownerDocument,walker=doc.createTreeWalker(node,4);
  let child;
  while((child=walker.nextNode())){
    if(start>=child.length){start-=child.length;continue;}
    const range=doc.createRange();
    range.setStart(child,start);range.setEnd(child,start+1);
    const hit=range.getBoundingClientRect(),box=area.getBoundingClientRect();
    if(hit.left<box.left||hit.right>box.right-8)area.scrollLeft+=hit.left-box.left-box.width*.25;
    if(hit.top<box.top||hit.bottom>box.bottom)area.scrollTop+=hit.top-box.top-box.height*.3;
    return true;
  }
  return false;
}

export function DocumentSource(props:Props){
  const {state,reader,lines,path,theme,zh,wrap,foreground,fontSize,searching}=props;
  const c=theme.colors,tones=workbenchTones(c),lineHeight=fontSize+8;
  const list=useRef<any>(null),sourceRoot=useRef<any>(null);
  const [width,setWidth]=useState(800);
  const [visible,setVisible]=useState(0),[query,setQuery]=useState(''),[index,setIndex]=useState(0);
  const matches=useMemo(()=>findSourceMatches(lines,searching?query:''),[lines,query,searching]);
  const cursor=matches.count?(index%matches.count+matches.count)%matches.count:0;
  const hit=useMemo(()=>matches.at(cursor),[matches,cursor]);
  const position=reader.position;
  const generation=useMemo(()=>({}),[width,wrap,fontSize,lines]);
  const {values,measure}=useDiffMeasurements(generation);
  const layout=useMemo(()=>sourceLayout(lines,width,fontSize,wrap,values),[lines,width,fontSize,wrap,values]);
  useDocumentCodeCopy(sourceRoot);
  const windowStart=state.startLine+Math.floor(visible/120)*120;
  useEffect(()=>{
    if(foreground)void reader.highlight(windowStart);
  },[reader,state.revision,windowStart,foreground,lines]);

  useLayoutEffect(()=>{
    const area=sourceRoot.current?.querySelector?.('[data-testid="document-source-lines"]');
    const offset=layout.offset(position.source);
    if(!area||Math.abs(area.scrollTop-offset)>1)
      list.current?.scrollToOffset?.({offset,animated:false});
    setVisible(position.source?.row??0);
    return ()=>{if(area?.clientHeight)position.source=layout.anchor(area.scrollTop);};
  },[position,layout]);

  useLayoutEffect(()=>{
    if(!hit)return;
    const jump=()=>{
      const area=sourceRoot.current?.querySelector?.('[data-testid="document-source-lines"]');
      if(!wrap&&area?.clientHeight){
        // Keep the first context line whole instead of clipping a few pixels.
        const above=Math.floor(area.clientHeight*.28/lineHeight);
        list.current?.scrollToOffset?.({offset:Math.max(0,hit.line-above)*lineHeight,animated:false});
      }else list.current?.scrollToIndex?.({index:hit.line,viewPosition:.28,animated:false});
    };
    jump();
    if(Platform.OS!=='web')return;
    const web=globalThis as any;
    let frame:number,attempts=0;
    const reveal=()=>{
      const area=sourceRoot.current?.querySelector?.('[data-testid="document-source-lines"]');
      if(revealColumn(area,state.startLine+hit.line,hit.range[0])||++attempts>=24)return;
      if(wrap&&attempts%6===0)jump();
      frame=web.requestAnimationFrame(reveal);
    };
    frame=web.requestAnimationFrame(reveal);
    return ()=>web.cancelAnimationFrame(frame);
  },[hit,index,lineHeight,state.startLine,wrap]);

  const codeStyle=useMemo(()=>({fontSize,lineHeight,...(Platform.OS==='web'?{
    whiteSpace:wrap?'pre-wrap':'pre',overflowWrap:'anywhere',tabSize:4,
  } as any:{})}),[fontSize,lineHeight,wrap]);
  const renderLine=({item:code,index:row}:{item:string;index:number})=>{
    const selected=hit?.line===row,number=state.startLine+row,token=state.tokens[String(number)];
    return <View testID="document-code-line" onLayout={wrap?event=>measure(String(row),event.nativeEvent.layout.height):undefined} style={{flexDirection:'row',minHeight:lineHeight,
      backgroundColor:selected?tones.selected:undefined}}>
      <DocumentLineNumber number={number} lineHeight={lineHeight} color={selected?tones.blue:c.foregroundMuted}/>
      <View testID="document-code-text" style={wrap?{flex:1,minWidth:0}:{flexShrink:0}}>
        <HighlightedCode code={code} path={path} theme={theme} spans={token?.code===code?token.spans:null}
          inlineChange={selected?hit.range:undefined} changeBackground={tones.track}
          style={codeStyle}/>
      </View>
    </View>;
  };
  const source=<FlatList testID="document-source-lines" ref={list}
    style={{flex:1,minHeight:0,minWidth:0,...(Platform.OS==='web'?{overflowX:wrap?'hidden':'auto'} as any:{})}}
    data={lines} keyExtractor={(_,i)=>String(state.startLine+i)} renderItem={renderLine}
    initialNumToRender={50} maxToRenderPerBatch={35} windowSize={7}
    getItemLayout={layout.item}
    onScroll={event=>{
      const anchor=layout.anchor(Math.max(0,event.nativeEvent.contentOffset.y));
      position.source=anchor;
      setVisible(prev=>Math.floor(anchor.row/120)===Math.floor(prev/120)?prev:anchor.row);
    }} scrollEventThrottle={48}/>;
  return <>
    {searching?<DocumentSearch colors={c} zh={zh} query={query} index={cursor} count={matches.count}
      change={value=>{setQuery(value);setIndex(0);}}
      step={delta=>setIndex(i=>i+delta)}
      close={()=>{setQuery('');setIndex(0);props.closeSearch();}}/>:null}
    <View testID={props.nativeHtml?'native-html-source':undefined} ref={sourceRoot} style={{flex:1,minHeight:0,minWidth:0}}
      onLayout={wrap||Platform.OS!=='web'?e=>{if(e.nativeEvent.layout.width>0)setWidth(e.nativeEvent.layout.width);}:undefined}>
      <DocumentGutterStyle/>
      {wrap||Platform.OS==='web'?source:<ScrollView horizontal style={{flex:1}}
        contentContainerStyle={{width:Math.max(width,props.maxLength*fontSize*.62+80),flex:1}}>{source}</ScrollView>}
    </View>
  </>;
}
