import {useCallback,useImperativeHandle,useLayoutEffect,useRef,type Ref} from 'react';
import {Platform} from 'react-native';
import type {ReadingPosition} from './document-reader';

export type MarkdownNavigation={go(anchor:string):void};

/** Remember one block and the distance into it. When images finish loading or
 * text reflows, offsets above the block can change after the first restore. */
export function useMarkdownNavigation(position:ReadingPosition,navigation?:Ref<MarkdownNavigation>){
  const scroll=useRef<any>(null),article=useRef<any>(null),headings=useRef(new Map<string,number>());
  const go=useCallback((anchor:string)=>{
    const offset=headings.current.get(anchor);
    const y=!anchor?0:offset===undefined?undefined:Platform.OS==='web'
      ?article.current?.children?.[offset]?.offsetTop:offset;
    if(y!==undefined)scroll.current?.scrollTo({y:Math.max(0,y-10),animated:false});
  },[]);
  useImperativeHandle(navigation,()=>({go}),[go]);
  const remember=useCallback((y:number)=>{
    if(y<0)return;
    const root=article.current;
    if(Platform.OS==='web'&&root?.children?.length){
      if(!root.clientHeight)return;
      const children=root.children;
      let start=0,end=children.length;
      while(start+1<end){
        const index=(start+end)>>1;
        if(children[index].offsetTop<=y)start=index;else end=index;
      }
      position.markdown={y,block:start,inset:y-children[start].offsetTop};
    }else position.markdown={y};
  },[position]);

  const restore=useCallback(()=>{
    const saved=position.markdown;
    if(!saved||!saved.y)return;
    const block=saved.block===undefined?null:article.current?.children?.[saved.block];
    const y=block&&saved.inset!==undefined?block.offsetTop+saved.inset:saved.y;
    scroll.current?.scrollTo({y:Math.max(0,y),animated:false});
  },[position]);
  useLayoutEffect(()=>{
    if(Platform.OS!=='web')return;
    const root=article.current,el=scroll.current?.getScrollableNode?.()??scroll.current;
    if(!root||!el?.addEventListener)return;
    restore();
    // RN scroll events can be throttled across a rapid tab switch.
    const record=()=>{if(el.clientHeight)remember(el.scrollTop);};
    el.addEventListener('scroll',record,{passive:true});
    return ()=>{record();el.removeEventListener('scroll',record);};
  },[restore,remember]);
  return {scroll,article,headings,go,restore,remember};
}
