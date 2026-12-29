import {createElement} from 'react';
import {View,Text} from 'react-native';
import {PreviewAction} from './preview-action';
import {clampZoom} from './pdf-layout';

type Props={
  zh:boolean;colors:any;width:number;page:number;total:number;zoom:number;contents:boolean;
  toggle():void;go(n:number):void;magnify(zoom:number):void;
};

export function PdfToolbar({zh,colors:c,width,page,total,zoom,contents,toggle,go,magnify}:Props){
  const digits=String(total).length,wide=width>=440;
  const field=Math.max(34,16+digits*8),percent=48;
  const totalWidth=14+digits*8,showTotal=width>=field+totalWidth+percent+5*30+16;
  const buttonWidth=Math.min(40,Math.max(28,Math.floor((width-field-percent-(showTotal?totalWidth:0)-16)/5)));
  const hint=zh?'点击适应宽度，Ctrl + 滚轮缩放':'Click to fit width. Ctrl + wheel to zoom';
  const button={colors:c,width:buttonWidth};
  return <View testID="pdf-toolbar" style={{height:41,flexDirection:'row',alignItems:'center',justifyContent:'center',
    borderBottomWidth:1,borderColor:c.border,paddingHorizontal:3}}>
    <PreviewAction {...button} width={wide?zh?62:90:buttonWidth} label={zh?'目录':'Contents'} icon="List"
      text={wide?zh?'目录':'Contents':undefined} active={contents} onPress={toggle}/>
    <PreviewAction {...button} label={zh?'上一页':'Previous page'} icon="ChevronLeft" onPress={()=>go(page-1)} disabled={page===1}/>
    {createElement('input',{key:page,'aria-label':zh?'页码':'Page number',defaultValue:page,inputMode:'numeric',enterKeyHint:'go',
      style:{fontSize:13,fontVariantNumeric:'tabular-nums',boxSizing:'border-box',height:29,width:field,
        textAlign:'center',border:'1px solid '+c.border,borderRadius:5,color:c.foreground,background:c.surface1},
      onFocus:(e:any)=>e.currentTarget.select(),
      onBlur:(e:any)=>{const el=e.currentTarget,n=Number(el.value);el.value=String(page);if(n!==page)go(n);},
      onKeyDown:(e:any)=>{
        if(e.key==='Escape')e.currentTarget.value=String(page);
        if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();e.currentTarget.blur();}
      }})}
    {showTotal?<Text numberOfLines={1} style={{width:totalWidth,textAlign:'center',fontSize:12,color:c.foregroundMuted,fontVariant:['tabular-nums']}}> / {total}</Text>:null}
    <PreviewAction {...button} label={zh?'下一页':'Next page'} icon="ChevronRight" onPress={()=>go(page+1)} disabled={page===total}/>
    <View style={{height:16,width:1,marginHorizontal:4,backgroundColor:c.border}}/>
    <PreviewAction {...button} label={zh?'缩小':'Zoom out'} icon="Minus" onPress={()=>magnify(clampZoom(zoom-.25))} disabled={zoom<=.25}/>
    <PreviewAction colors={c} width={percent} label={zh?'适应宽度':'Fit width'} hint={hint} text={Math.round(zoom*100)+'%'} onPress={()=>magnify(1)}/>
    <PreviewAction {...button} label={zh?'放大':'Zoom in'} icon="Plus" onPress={()=>magnify(clampZoom(zoom+.25))} disabled={zoom>=8}/>
  </View>;
}
