import {memo,useEffect,useMemo,type ReactNode,type Ref} from 'react';
import {Platform,View,Text} from 'react-native';
import {ExternalLink} from '@getpaseo/plugin/client/ui';
import {ScrollView,copyText,useToast} from './native-components';
import {HighlightedCode,editorCodeFontFamily} from './syntax';
import {documentLink} from '../shared/document';
import {workbenchTones} from './theme';
import {PreviewAction} from './preview-action';
import {MarkdownImage} from './markdown-image';
import {createMarkdownImages,type MarkdownAsset} from './markdown-assets';
import {decodeAnchor,tableWidth,type MarkdownBlock,type MarkdownModel} from './markdown-model';
import {useMarkdownNavigation,type MarkdownNavigation} from './markdown-navigation';
import type {ReadingPosition} from './document-reader';

type Props={
  document:MarkdownModel;position:ReadingPosition;navigation?:Ref<MarkdownNavigation>;
  path:string;theme:any;fontSize:number;zh:boolean;open?(path:string):void;asset:MarkdownAsset;
};

function CodeBlock({node,theme,fontSize,zh}:Pick<Props,'theme'|'fontSize'|'zh'>&{node:MarkdownBlock}){
  const c=theme.colors,toast=useToast();
  const lines=useMemo(()=>node.lines??node.content.split(/\r\n|\n|\r/).map(code=>({code,spans:[]})),[node]);
  const copy=()=>void copyText(node.content).then(
    ()=>toast.show(zh?'代码已复制':'Code copied'),
    ()=>toast.error(zh?'无法复制，请选择代码':'Select the code to copy it'),
  );
  return <View testID="markdown-code" style={{flexDirection:'row',backgroundColor:c.surface1,
    borderRadius:6,borderWidth:1,borderColor:c.border,marginBottom:12,overflow:'hidden'}}>
    <ScrollView horizontal style={{flex:1,minWidth:0}} contentContainerStyle={{padding:10}}>
      <View>{lines.map((line,i)=>i===lines.length-1&&!line.code?null:
        <HighlightedCode key={i} code={line.code||' '} path="" spans={line.spans} theme={theme} style={{fontSize:fontSize-1,lineHeight:fontSize+7}}/>)}</View>
    </ScrollView>
    <PreviewAction label={zh?'复制代码':'Copy code'} icon="Copy" colors={c} onPress={copy}/>
  </View>;
}

/** Render structured tokens as RN components; never insert parser-produced HTML. */
export const DocumentMarkdown=memo(function DocumentMarkdown(props:Props){
  const {document,theme,fontSize:size,zh,position}=props,c=theme.colors;
  const images=useMemo(()=>createMarkdownImages(props.asset),[props.asset]);
  useEffect(()=>()=>images.clear(),[images]);
  const nav=useMarkdownNavigation(position,props.navigation),tones=workbenchTones(c);
  const textStyle={color:c.foreground,fontSize:size,lineHeight:Math.round(size*1.65)};
  const link={color:tones.blue,textDecorationLine:'underline' as const};

  function image(node:MarkdownBlock,index:number,block:boolean,linked=false){
    return <MarkdownImage key={index} href={node.attrs?.src||''} alt={node.content} path={props.path}
      colors={c} zh={zh} images={images} linked={linked} open={props.open} block={block}/>;
  }
  function inline(values:MarkdownBlock[],linked=false):ReactNode[]{
    return values.map((node,index)=>{
      if(node.type==='image')return image(node,index,false,linked);
      if(node.type==='softbreak'||node.type==='hardbreak')return '\n';
      const children=node.nodes.length?inline(node.nodes,linked||node.type==='link_open'):node.content;
      if(node.type==='link_open'){
        const href=node.attrs?.href||'',target=documentLink(props.path,href);
        if(target?.path===props.path&&target.fragment!==undefined){
          const anchor=decodeAnchor(target.fragment);
          if(!target.fragment||anchor&&document.headings.some(h=>h.anchor===anchor))
            return <Text key={index} accessibilityRole="link" onPress={()=>nav.go(anchor)} style={link}>{children}</Text>;
        }else if(target&&props.open){
          return <Text key={index} accessibilityRole="link" onPress={()=>props.open?.(target.path)} style={link}>{children}</Text>;
        }else if(/^https?:\/\//i.test(href)){
          return <ExternalLink key={index} href={href}><Text style={link}>{children}</Text></ExternalLink>;
        }
        return <Text key={index}>{children}</Text>;
      }
      const style=node.type==='code_inline'?{fontFamily:editorCodeFontFamily,backgroundColor:c.surface2,fontSize:size-1}
        :node.type==='strong_open'?{fontWeight:'700' as const}:node.type==='em_open'?{fontStyle:'italic' as const}
        :node.type==='s_open'?{textDecorationLine:'line-through' as const}:undefined;
      return <Text key={index} style={style}>{children}</Text>;
    });
  }
  function blocks(values:MarkdownBlock[],parent?:MarkdownBlock):ReactNode[]{
    return values.map((node,index)=>{
      if(node.type==='inline'){
        if(node.nodes.length===1&&node.nodes[0].type==='image')return image(node.nodes[0],index,true);
        const align=parent?.attrs?.style?.match(/text-align:\s*(left|right|center)/)?.[1] as 'left'|'right'|'center'|undefined;
        return <Text key={index} selectable style={[textStyle,{textAlign:align,fontWeight:parent?.type==='th_open'?'600':undefined}]}>{inline(node.nodes)}</Text>;
      }
      if(node.type==='heading_open'){
        const fontSize=Math.round(size*(node.tag==='h1'?1.65:node.tag==='h2'?1.35:1.12));
        return <View key={index}
          ref={node.anchor&&Platform.OS==='web'?element=>{if(element)nav.headings.current.set(node.anchor!,index);}:undefined}
          onLayout={Platform.OS==='web'?undefined:e=>{if(node.anchor)nav.headings.current.set(node.anchor,e.nativeEvent.layout.y);}}
          style={{marginTop:index?12:0,marginBottom:8,paddingBottom:node.tag==='h1'?6:0,
            borderBottomWidth:node.tag==='h1'?1:0,borderColor:c.border}}>
          <Text accessibilityRole="header" selectable style={{color:c.foreground,fontSize,lineHeight:Math.round(fontSize*1.4),fontWeight:'700'}}>
            {node.nodes.flatMap(n=>n.nodes.length?inline(n.nodes):[n.content])}
          </Text>
        </View>;
      }
      if(node.type==='fence'||node.type==='code_block')return <CodeBlock key={index} node={node} theme={theme} fontSize={size} zh={zh}/>;
      if(node.type==='hr')return <View key={index} style={{height:1,backgroundColor:c.border,marginVertical:12}}/>;
      const content=node.nodes.length?blocks(node.nodes,node):node.content?<Text selectable style={textStyle}>{node.content}</Text>:null;
      if(node.type==='table_open')return <ScrollView key={index} testID="markdown-table" horizontal style={{marginBottom:12}}
        contentContainerStyle={{minWidth:'100%'}}>
        <View style={{flexGrow:1,flexBasis:0,minWidth:tableWidth(node,size),borderWidth:1,borderColor:c.border,borderRadius:6,overflow:'hidden'}}>{content}</View>
      </ScrollView>;
      if(node.type==='tr_open')return <View key={index} style={{flexDirection:'row',borderTopWidth:parent?.type==='thead_open'?0:1,borderColor:c.border}}>{content}</View>;
      if(node.type==='th_open'||node.type==='td_open')return <View key={index} style={{flex:1,minWidth:0,paddingHorizontal:9,paddingVertical:6,
        backgroundColor:node.type==='th_open'?c.surface1:undefined}}>{content}</View>;
      if(node.type==='blockquote_open')return <View key={index} style={{borderLeftWidth:3,borderColor:tones.blue,paddingLeft:11,marginVertical:6}}>{content}</View>;
      if(node.type==='list_item_open'){
        const ordered=parent?.type==='ordered_list_open';
        return <View key={index} style={{flexDirection:'row',paddingLeft:3,marginBottom:4}}>
          <Text style={[textStyle,{minWidth:18,paddingRight:5,color:c.foregroundMuted}]}>{ordered?String(Number(parent.attrs?.start||1)+index)+'.':'•'}</Text>
          <View style={{flex:1,minWidth:0}}>{content}</View>
        </View>;
      }
      const tight=(parent?.type==='list_item_open'||parent?.type==='blockquote_open')&&index===values.length-1;
      return <View key={index} style={{marginBottom:node.type==='paragraph_open'&&!tight?10:0}}>{content}</View>;
    });
  }
  return <ScrollView testID="document-markdown-scroll" ref={nav.scroll} style={{flex:1,minHeight:0}}
    onContentSizeChange={nav.restore} scrollEventThrottle={64}
    onScroll={Platform.OS==='web'?undefined:e=>nav.remember(e.nativeEvent.contentOffset.y)}>
    <View ref={nav.article} testID="document-markdown" style={{paddingHorizontal:16,paddingTop:16,paddingBottom:36,
      maxWidth:848,width:'100%',alignSelf:'center'}}>{blocks(document.blocks)}</View>
  </ScrollView>;
});
