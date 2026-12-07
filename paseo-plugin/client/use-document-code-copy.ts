import {useEffect,type RefObject} from 'react';
import {Platform} from 'react-native';

/** Copy only selected source, preserving partial lines, indentation and blanks. */
export function useDocumentCodeCopy(root:RefObject<any>){
  useEffect(()=>{
    if(Platform.OS!=='web')return;
    const document=(globalThis as any).document;if(!document)return;
    const copy=(event:any)=>{
      const selection=document.getSelection(),container=root.current;
      if(!selection?.rangeCount||selection.isCollapsed||!container||!event.clipboardData)return;
      const range=selection.getRangeAt(0);
      if(!container.contains(range.startContainer)||!container.contains(range.endContainer))return;
      const parts:string[]=[];
      for(const node of container.querySelectorAll('[data-testid="document-code-text"]')){
        if(!range.intersectsNode(node))continue;
        const part=document.createRange();part.selectNodeContents(node);
        if(range.compareBoundaryPoints(0,part)>0)part.setStart(range.startContainer,range.startOffset);
        if(range.compareBoundaryPoints(2,part)<0)part.setEnd(range.endContainer,range.endOffset);
        parts.push(part.toString());
      }
      if(parts.length){event.clipboardData.setData('text/plain',parts.join('\n'));event.preventDefault();}
    };
    document.addEventListener('copy',copy);
    return()=>document.removeEventListener('copy',copy);
  },[root]);
}
