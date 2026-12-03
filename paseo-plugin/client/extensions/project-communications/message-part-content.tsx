import {useState,type ReactNode} from 'react';
import {Pressable,Text,View} from 'react-native';
import {Icon} from '../../native-components';
import type {ForwardedPart,MessageContent} from '../../../shared/extensions/project-communications/message-parts';
import {flattenForwarded} from '../../../shared/extensions/project-communications/message-parts';
import {topicTime} from '../../../shared/extensions/project-communications/topics';
import {useColors} from './ui';

type Props={content:MessageContent;renderAsset(id:string,width?:number):ReactNode;selection?(key:string,label:string):ReactNode;expandedInitially?:boolean};
const bodyStyle={fontSize:11.5,lineHeight:18,textAlign:'left' as const};
const metaStyle={fontSize:10,lineHeight:15,textAlign:'left' as const};
function Assets({ids,renderAsset}:{ids:string[];renderAsset:Props['renderAsset']}){
  const [width,setWidth]=useState<number>();
  return ids.length?<View onLayout={event=>setWidth(event.nativeEvent.layout.width)} style={{flexDirection:'row',flexWrap:'wrap',gap:8,paddingTop:4}}>{ids.map(id=>renderAsset(id,width))}</View>:null;
}
/** Read and confirmation views share the same hierarchy; checkboxes are only
 * supplied by the original-material picker. */
export function MessagePartContent({content,renderAsset,selection,expandedInitially=false}:Props){
  const c=useColors(),[quoteOpen,setQuoteOpen]=useState(expandedInitially),quote=content.quote;
  return <View style={{gap:7,minWidth:0}}>
    {quote?<View testID="topic-quote-content" style={{borderLeftWidth:2,borderLeftColor:c.foregroundMuted,paddingLeft:8,paddingVertical:3,gap:3,backgroundColor:c.surface2}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:3}}>
        {selection?.('quote','选择引用内容')}
        <Pressable accessibilityRole="button" accessibilityLabel={quoteOpen?'收起引用':'展开引用'} accessibilityState={{expanded:quoteOpen}}
          onPress={()=>setQuoteOpen(value=>!value)} style={{flex:1,minWidth:0,flexDirection:'row',alignItems:'center',gap:5,paddingVertical:3}}>
          <Icon name="Reply" size={12} color={c.foregroundMuted}/>
          <Text numberOfLines={1} style={[metaStyle,{flex:1,color:c.foregroundMuted}]}>{quote.sender+' · '+(quote.truncated?'引用节选':'引用')+(quote.assetIds.length?' · '+quote.assetIds.length+' 个附件':'')+(quote.createdAt?' · '+topicTime(quote.createdAt):'')}</Text>
          <Icon name={quoteOpen?'ChevronUp':'ChevronDown'} size={12} color={c.foregroundMuted}/>
        </Pressable>
      </View>
      {quote.text?<Text selectable numberOfLines={quoteOpen?undefined:2} style={[bodyStyle,{color:c.foregroundMuted}]}>{quote.text}</Text>:null}
      {quote.state==='unavailable'?<Text style={[metaStyle,{color:c.foregroundMuted}]}>引用内容未收录</Text>:null}
      {quoteOpen?<Assets ids={quote.assetIds} renderAsset={renderAsset}/>:null}
    </View>:null}
    {content.body?<Text selectable style={[bodyStyle,{color:c.foreground}]}>{content.body}</Text>:null}
    {content.forwarded.length?<ForwardedCard parts={content.forwarded} {...{renderAsset,selection,expandedInitially}}/>:null}
    {content.incomplete?<Text style={[metaStyle,{color:c.statusWarning}]}>转发内容未完整读取</Text>:null}
  </View>;
}
function ForwardedCard({parts,renderAsset,selection,expandedInitially}:Pick<Props,'renderAsset'|'selection'|'expandedInitially'>&{parts:ForwardedPart[]}){
  const c=useColors(),[open,setOpen]=useState(expandedInitially),[limit,setLimit]=useState(30),all=flattenForwarded(parts);
  const assets=new Set(all.flatMap(part=>part.assetIds));
  return <View testID="topic-forwarded-content" style={{borderWidth:1,borderColor:c.border,borderRadius:5,minWidth:0,overflow:'hidden'}}>
    <Pressable accessibilityRole="button" accessibilityLabel={open?'收起聊天记录':'展开聊天记录'} accessibilityState={{expanded:open}}
      onPress={()=>setOpen(value=>!value)} style={{flexDirection:'row',alignItems:'center',gap:6,padding:8,backgroundColor:c.surface2}}>
      <Icon name="Layers" size={13} color={c.foregroundMuted}/>
      <Text style={[bodyStyle,{flex:1,color:c.foreground}]}>{'聊天记录 · '+all.length+' 条'+(assets.size?' · '+assets.size+' 个附件':'')}</Text>
      <Icon name={open?'ChevronUp':'ChevronDown'} size={13} color={c.foregroundMuted}/>
    </Pressable>
    {open?<View style={{paddingHorizontal:8}}>
      {parts.slice(0,limit).map(part=><View key={part.key} testID={'topic-part-'+part.key} style={{paddingVertical:7,gap:5,borderTopWidth:1,borderTopColor:c.border}}>
        <View style={{flexDirection:'row',alignItems:'flex-start',gap:4}}>
          {selection?.(part.key,'选择转发消息：'+(part.text.slice(0,24)||part.sender))}
          <View style={{flex:1,minWidth:0,gap:3}}>
            <Text style={[metaStyle,{color:c.foregroundMuted}]}>{part.sender+(part.createdAt?' · '+topicTime(part.createdAt):'')}</Text>
            {part.text?<Text selectable style={[bodyStyle,{color:c.foreground}]}>{part.text}</Text>:null}
            <Assets ids={part.assetIds} renderAsset={renderAsset}/>
            {part.children.length?<ForwardedCard parts={part.children} {...{renderAsset,selection,expandedInitially}}/>:null}
          </View>
        </View>
      </View>)}
      {parts.length>limit?<Pressable accessibilityRole="button" onPress={()=>setLimit(value=>value+30)} style={{padding:8}}><Text style={[bodyStyle,{color:c.accent}]}>更多记录</Text></Pressable>:null}
    </View>:<View style={{paddingHorizontal:8,paddingBottom:7,gap:2}}>
      {parts.slice(0,2).map(part=><Text key={part.key} numberOfLines={1} style={[metaStyle,{color:c.foregroundMuted}]}>{part.sender+'：'+(part.text||part.assetIds.length+' 个附件')}</Text>)}
    </View>}
  </View>;
}
