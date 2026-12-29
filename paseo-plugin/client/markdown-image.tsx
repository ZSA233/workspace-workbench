import {createElement,useLayoutEffect,useState} from 'react';
import {Image,Platform,Pressable,Text} from 'react-native';
import {documentLink} from '../shared/document';
import type {createMarkdownImages} from './markdown-assets';
import {ImageLightbox} from './components/image-lightbox';

type Props={
  path:string;href:string;alt:string;zh:boolean;block:boolean;linked:boolean;
  colors:any;images:ReturnType<typeof createMarkdownImages>;open?(path:string):void;
};
export function MarkdownImage({href,alt,zh,block,linked,colors:c,images,...props}:Props){
  const [expanded,setExpanded]=useState(false),[ratio,setRatio]=useState(0);
  const target=documentLink(props.path,href),[uri,setUri]=useState(''),[error,setError]=useState('');
  const path=target?.path;
  useLayoutEffect(()=>{
    let live=true;
    setUri('');setError('');
    if(!path){setError(zh?'仅支持工作区内图片':'Only local images are available');return;}
    void images.get(path).then(value=>{if(live)setUri(value);},reason=>{
      if(!live)return;
      setError(reason?.code==='image_preview_limit'?
        zh?'图片超出预览范围':'Image preview limit exceeded':zh?'图片加载失败':'Image unavailable');
    });
    return ()=>{live=false;};
  },[path,images,zh]);
  const name=alt||target?.path.split('/').at(-1)||(zh?'插图':'Image');
  const unavailable=()=>setError(zh?'图片无法显示':'Image unavailable');
  if(error||!uri)return <Text style={{color:c.foregroundMuted,fontSize:12}}>{name} · {error||(zh?'加载中…':'Loading…')}</Text>;
  if(Platform.OS==='web'){
    const picture=createElement('img',{src:uri,alt:name,draggable:false,onError:unavailable,
      style:{display:'block',maxWidth:'100%',height:'auto',maxHeight:block?'min(68vh, 760px)':'18em',objectFit:'contain'}});
    if(linked)return picture;
    return <>
      {createElement('button',{type:'button','data-testid':'markdown-image','aria-label':(zh?'放大图片 ':'Enlarge image ')+name,
        title:zh?'点击放大':'Enlarge image',onClick:()=>setExpanded(true),style:{
          display:block?'block':'inline-block',maxWidth:'100%',padding:0,margin:block?'4px auto':0,border:0,
          background:'transparent',borderRadius:4,overflow:'hidden',verticalAlign:'middle',cursor:'zoom-in',
        }},picture)}
      {expanded?<ImageLightbox id="markdown-image-dialog" title={name} name={name} uri={uri} zh={zh} onClose={()=>setExpanded(false)}/>:null}
    </>;
  }
  const picture=<Image accessibilityLabel={name} source={{uri}} resizeMode="contain" onError={unavailable}
    onLoad={({nativeEvent:{source}})=>{if(source.width&&source.height)setRatio(source.width/source.height);}}
    style={{width:'100%',maxHeight:620,aspectRatio:ratio||2,marginVertical:4}}/>;
  if(linked)return picture;
  return <Pressable disabled={!target||!props.open} accessibilityRole="button" accessibilityLabel={name}
    onPress={()=>target&&props.open?.(target.path)} style={{width:'100%'}}>
    {picture}
  </Pressable>;
}
