import {Pressable,Text} from 'react-native';
import {controlTitle} from './components/control-title';
import {Icon} from './native-components';
import {workbenchTones} from './theme';

type Props={
  label:string; onPress():void; colors:any;
  icon?:string; text?:string; hint?:string; width?:number;
  disabled?:boolean; active?:boolean;
};

/** Fit a single reader toolbar row while keeping the whole button clickable. */
export function PreviewAction({label,onPress,colors,icon,text,hint,width=38,disabled,active}:Props){
  const tones=workbenchTones(colors),color=active?tones.blue:colors.foreground;
  return <Pressable ref={controlTitle(hint??label)} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{disabled,selected:active}} disabled={disabled} onPress={onPress}
    style={({pressed,hovered}:any)=>({
      width,height:38,flexShrink:0,alignItems:'center',justifyContent:'center',flexDirection:'row',gap:5,
      opacity:disabled?.36:1,borderRadius:5,
      backgroundColor:active||pressed?tones.selected:hovered&&!disabled?tones.hover:'transparent',
    })}>
    {icon?<Icon name={icon} size={16} color={color}/>:null}
    {text?<Text numberOfLines={1} style={{color,fontSize:12,fontVariant:['tabular-nums']}}>{text}</Text>:null}
  </Pressable>;
}
