import {Text,View} from 'react-native';
import {PreviewAction} from '../preview-action';

type Props={
  zh:boolean;colors:any;scale:number;fit:number;automatic:boolean;reset():void;
  zoom(scale:number):void;fullscreen?():void;
};

/** All percentages use original image pixels. Both fit and 1:1 have explicit targets. */
export function MediaZoom({zh,colors,scale,fit,automatic,reset,zoom,fullscreen}:Props){
  const percent=Math.round(scale*100);
  return <View style={{flexDirection:'row',alignItems:'center'}}>
    <PreviewAction label={zh?'适应窗口':'Fit'} colors={colors} width={42} text={zh?'适应':'Fit'} active={automatic} onPress={reset}/>
    <PreviewAction label={zh?'缩小':'Zoom out'} colors={colors} icon="Minus"
      disabled={scale<=Math.min(.01,fit)} onPress={()=>zoom(scale/1.5)}/>
    <Text style={{fontSize:12,minWidth:44,textAlign:'center',fontVariant:['tabular-nums'],color:colors.foreground}}>
      {percent?percent+'%':'<1%'}
    </Text>
    <PreviewAction label={zh?'放大':'Zoom in'} colors={colors} icon="Plus"
      disabled={scale>=Math.max(8,fit*8)} onPress={()=>zoom(scale*1.5)}/>
    <PreviewAction label={zh?'原始尺寸':'Original size (100%)'} text="1:1" colors={colors}
      active={!automatic&&Math.abs(scale-1)<.0001} onPress={()=>zoom(1)}/>
    {fullscreen?<PreviewAction label={zh?'全屏':'Full screen'} icon="Maximize" colors={colors} onPress={fullscreen}/>:null}
  </View>;
}
