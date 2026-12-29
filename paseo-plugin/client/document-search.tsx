import {Platform,Text,View} from 'react-native';
import {TextInput} from './native-components';
import {PreviewAction} from './preview-action';
import {workbenchTones} from './theme';

type Props={
  colors:any;zh:boolean;query:string;index:number;count:number;
  change(query:string):void;step(delta:number):void;close():void;
};

export function DocumentSearch({colors:c,zh,query,index,count,change,step,close}:Props){
  const label=zh?'查找已加载的源码':'Find in loaded source';
  const missing=!!query&&!count;
  return <View testID="document-search" style={{flexDirection:'row',alignItems:'center',paddingLeft:8,paddingRight:2,
    borderBottomWidth:1,borderColor:c.border,minHeight:44}}>
    <View style={{flex:1,minWidth:0,borderWidth:1,borderRadius:5,borderColor:missing?workbenchTones(c).warn:c.border,
      backgroundColor:c.surface1,flexDirection:'row',alignItems:'center',marginRight:4}}>
      <TextInput autoFocus accessibilityLabel={label} placeholder={label} placeholderTextColor={c.foregroundMuted}
        autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={1024}
        submitBehavior="submit" returnKeyType="search" value={query} onChangeText={change}
        onSubmitEditing={Platform.OS==='web'?undefined:()=>step(1)}
        onKeyPress={event=>{
          const key=event.nativeEvent as any;
          if(key.isComposing||key.keyCode===229)return;
          if(key.key==='Escape'){event.preventDefault();event.stopPropagation();close();}
          if(Platform.OS==='web'&&key.key==='Enter'){
            event.preventDefault();event.stopPropagation();step(key.shiftKey?-1:1);
          }
        }}
        style={{flex:1,minWidth:0,color:c.foreground,fontSize:13,paddingVertical:6,paddingHorizontal:8}}/>
      {query?<Text testID="document-match-count" accessibilityLiveRegion="polite" style={{paddingRight:7,fontSize:12,
        color:missing?workbenchTones(c).warn:c.foregroundMuted,fontVariant:['tabular-nums']}}>{count?index+1:0}/{count}</Text>:null}
    </View>
    <PreviewAction label={zh?'上一处':'Previous match'} icon="ChevronUp" colors={c} disabled={!count} onPress={()=>step(-1)}/>
    <PreviewAction label={zh?'下一处':'Next match'} icon="ChevronDown" colors={c} disabled={!count} onPress={()=>step(1)}/>
    <PreviewAction label={zh?'关闭查找':'Close search'} icon="X" colors={c} onPress={close}/>
  </View>;
}
