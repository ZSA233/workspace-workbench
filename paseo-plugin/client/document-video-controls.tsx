import {createElement,useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {PreviewAction} from './preview-action';
import {useWorkbenchLocale} from './i18n';

const colors={surface0:'#111111',accent:'#68bbff',foreground:'#f4f4f4'};
function timestamp(value:number){
  const seconds=Math.max(0,Math.floor(value||0));
  const pad=(n:number)=>String(n).padStart(2,'0');
  const minutes=Math.floor(seconds/60);
  return (minutes>=60?Math.floor(minutes/60)+':'+pad(minutes%60):minutes)+':'+pad(seconds%60);
}

/** Only the zoomed picture needs custom controls. A narrow player gives
 * seeking its own track so every control remains available at 320px. */
export function DocumentVideoControls({video,fullscreen,width}:{width:number;video:any;fullscreen():void}){
  const zh=useWorkbenchLocale()==='zh-CN',compact=width<420;
  const [state,setState]=useState({paused:true,time:0,duration:0,volume:1,muted:false}),[error,setError]=useState('');
  useEffect(()=>{
    if(!video)return;
    const update=()=>setState({
      paused:video.paused,time:video.currentTime||0,duration:Number.isFinite(video.duration)?video.duration:0,
      volume:video.volume,muted:video.muted||video.volume===0,
    });
    const events=['play','pause','ended','timeupdate','durationchange','volumechange','loadedmetadata'];
    update();
    for(const event of events)video.addEventListener(event,update);
    return ()=>{for(const event of events)video.removeEventListener(event,update);};
  },[video]);
  const play=()=>{
    setError('');
    if(!video)return;
    if(!video.paused)video.pause();
    else void video.play().catch(()=>setError(zh?'请再点击播放':'Tap play to start'));
  };
  const mute=()=>{
    if(!video)return;
    if(video.volume===0)video.volume=.5;
    video.muted=!state.muted;
  };
  const track={accentColor:colors.accent,cursor:'pointer',height:24,margin:0};
  const seek=createElement('input',{type:'range','data-media-ui':true,'aria-label':zh?'播放进度':'Seek',
    min:0,max:state.duration||1,step:.05,value:Math.min(state.time,state.duration||1),disabled:!state.duration,
    onChange:(event:any)=>{
      if(!video)return;
      const time=Number(event.target.value);
      video.currentTime=time;
      setState(previous=>({...previous,time}));
    },style:{...track,...(compact?{display:'block',width:'100%'}:{flex:'1 1 60px',minWidth:60,width:60})}});
  const volume=createElement('input',{type:'range','data-media-ui':true,'aria-label':zh?'音量':'Volume',
    min:0,max:1,step:.05,value:state.muted?0:state.volume,
    onChange:(event:any)=>{
      if(!video)return;
      const volume=Number(event.target.value);
      video.volume=volume;video.muted=volume===0;
      setState(previous=>({...previous,volume,muted:volume===0}));
    },style:{...track,width:64,minWidth:38,flexShrink:1}});
  return createElement('div',{'data-testid':'document-video-controls','data-media-ui':'true',
    style:{position:'absolute',left:8,right:8,bottom:8,padding:'4px 8px',background:'#111e',borderRadius:8}},<>
    {error?<Text style={{fontSize:12,color:colors.foreground,padding:4}}>{error}</Text>:null}
    {compact?seek:null}
    <View style={{flexDirection:'row',alignItems:'center',gap:4}}>
      <PreviewAction colors={colors} label={state.paused?zh?'播放':'Play':zh?'暂停':'Pause'}
        icon={state.paused?'Play':'Pause'} onPress={play}/>
      {!compact?seek:null}
      <Text numberOfLines={1} style={{fontSize:12,color:colors.foreground,fontVariant:['tabular-nums'],flexShrink:0}}>
        {timestamp(state.time)} / {timestamp(state.duration)}
      </Text>
      {compact?<View style={{flex:1}}/>:null}
      <PreviewAction colors={colors} label={state.muted?zh?'取消静音':'Unmute':zh?'静音':'Mute'}
        icon={state.muted?'VolumeX':'Volume2'} onPress={mute}/>
      {volume}
      <PreviewAction colors={colors} label={zh?'全屏':'Full screen'} icon="Maximize" onPress={fullscreen}/>
    </View>
  </>);
}
