import {ActivityIndicator,Pressable,Text,View} from 'react-native';
import {controlTitle} from './components/control-title';
import {Icon,ScrollView} from './native-components';
import {workbenchTones} from './theme';

type Props={
  colors:any;testID:string;title:string;detail?:string;zh:boolean;busy?:boolean;
  action?:{label:string;run():void};download?():void;
};

/** One status and only actions the current source permits. Keep buttons
 * reachable even in a short split pane or above the phone keyboard. */
export function PreviewStatus({testID,title,detail,colors:c,zh,busy,action,download}:Props){
  const tones=workbenchTones(c);
  const button=(label:string,run:()=>void,primary:boolean)=>
    <Pressable accessibilityRole="button" accessibilityLabel={label} ref={controlTitle(label)} onPress={run}
      style={({pressed,hovered}:any)=>({
        paddingHorizontal:14,minHeight:38,alignItems:'center',justifyContent:'center',borderRadius:6,
        backgroundColor:primary||pressed?tones.selected:hovered?tones.hover:'transparent',
      })}>
      <Text style={{color:primary?tones.blue:c.foreground,fontSize:13,fontWeight:'500'}}>{label}</Text>
    </Pressable>;
  return <ScrollView testID={testID} style={{flex:1,minHeight:0}}
    contentContainerStyle={{flexGrow:1,alignItems:'center',justifyContent:'center',gap:9,padding:16}}>
    {busy?<ActivityIndicator color={tones.blue}/>:<Icon name="File" size={30} color={c.foregroundMuted}/>}
    <Text accessibilityLiveRegion="polite" style={{color:c.foreground,fontSize:14,textAlign:'center'}}>{title}</Text>
    {detail?<Text selectable style={{color:c.foregroundMuted,fontSize:12,textAlign:'center',maxWidth:480}}>{detail}</Text>:null}
    {action||download?<View style={{flexDirection:'row',flexWrap:'wrap',justifyContent:'center',gap:4,marginTop:4}}>
      {action?button(action.label,action.run,!busy):null}
      {download?button(zh?'下载原文件':'Download original',download,!action):null}
    </View>:null}
  </ScrollView>;
}
