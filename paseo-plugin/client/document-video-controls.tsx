import {createElement,useEffect,useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {Icon} from './native-components';
import {useWorkbenchLocale} from './i18n';
const timestamp=(value:number)=>{const seconds=Math.max(0,Math.floor(value||0));return`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;};
/** Only used while the picture is zoomed, so controls never scale or move with it. */
export function DocumentVideoControls({video,theme,fullscreen}:{video:any;theme:any;fullscreen():void}){
  const zh=useWorkbenchLocale()==='zh-CN',[state,setState]=useState({paused:true,time:0,duration:0,volume:1,muted:false}),[error,setError]=useState('');
  useEffect(()=>{if(!video)return;const update=()=>setState({paused:video.paused,time:video.currentTime||0,duration:Number.isFinite(video.duration)?video.duration:0,volume:video.volume,muted:video.muted});const events=['play','pause','ended','timeupdate','durationchange','volumechange','loadedmetadata'];update();for(const event of events)video.addEventListener(event,update);return()=>{for(const event of events)video.removeEventListener(event,update);};},[video]);
  const play=()=>{setError('');if(!video)return;if(!video.paused)video.pause();else void video.play().catch(()=>setError(zh?'请再点击播放':'Tap play to start'));};
  const control=(label:string,icon:string,action:()=>void)=><Pressable accessibilityRole="button" accessibilityLabel={label} onPress={action} {...{title:label}} style={{width:32,height:36,alignItems:'center',justifyContent:'center',flexShrink:0}}><Icon name={icon} size={16} color="#eee"/></Pressable>;
  return createElement('div',{'data-testid':'document-video-controls','data-media-ui':'true',style:{position:'absolute',left:8,right:8,bottom:8,padding:4,background:'#111e',borderRadius:4}},<>
    {error?<Text style={{fontSize:11,color:'#eee',padding:4}}>{error}</Text>:null}
    <View style={{flexDirection:'row',alignItems:'center',gap:4}}>
      {control(state.paused?(zh?'播放':'Play'):(zh?'暂停':'Pause'),state.paused?'Play':'Pause',play)}
      {createElement('input',{type:'range','data-media-ui':true,'aria-label':zh?'播放进度':'Seek',min:0,max:state.duration||1,step:.05,value:Math.min(state.time,state.duration||1),disabled:!state.duration,onChange:(event:any)=>{if(video){const time=Number(event.target.value);video.currentTime=time;setState(previous=>({...previous,time}));}},style:{flex:'1 1 40px',minWidth:40,width:40,accentColor:theme.colors.accent,cursor:'pointer'}})}
      <Text style={{fontSize:10,color:'#eee',fontVariant:['tabular-nums'],flexShrink:0}}>{timestamp(state.time)} / {timestamp(state.duration)}</Text>
      {control(state.muted?(zh?'取消静音':'Unmute'):(zh?'静音':'Mute'),state.muted?'VolumeX':'Volume2',()=>{if(video){if(video.volume===0)video.volume=.5;video.muted=!video.muted;}})}
      {createElement('input',{type:'range','data-media-ui':true,'aria-label':zh?'音量':'Volume',min:0,max:1,step:.05,value:state.muted?0:state.volume,onChange:(event:any)=>{if(video){const volume=Number(event.target.value);video.volume=volume;video.muted=volume===0;setState(previous=>({...previous,volume,muted:volume===0}));}},style:{width:40,minWidth:32,flexShrink:1,accentColor:theme.colors.accent,cursor:'pointer'}})}
      {control(zh?'全屏':'Full screen','Maximize',fullscreen)}
    </View>
  </>);
}
