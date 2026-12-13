import type {PDFDocumentProxy,OutlineItem} from 'pdfjs-dist/build/pdf.min.mjs';

export const gap=12;
export const clampZoom=(zoom:number)=>Math.max(.25,Math.min(8,zoom));
export function wheelZoom(event:{ctrlKey:boolean;metaKey:boolean;shiftKey:boolean;altKey:boolean;deltaMode:number;deltaY:number},zoom:number,height:number){
  if(!(event.ctrlKey||event.metaKey)||event.shiftKey||event.altKey||!Number.isFinite(event.deltaY)||!event.deltaY)return;
  const pixels=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?height:1);
  return clampZoom(zoom*Math.exp(Math.max(-.45,Math.min(.45,-pixels*.002))));
}

// Page dimensions are learned as pages enter the viewport. Prefix heights
// allow a jump to a distant page without requesting every preceding page.
export function pdfLayout(count:number,viewport:number,zoom:number,ratios:Map<number,number>){
  const width=Math.max(1,viewport-2*gap)*zoom;
  const left=Math.max(gap,(viewport-width)/2);
  const offsets=new Float64Array(count+1);
  offsets[0]=gap;
  const fallback=ratios.get(1)??Math.SQRT2;
  for(let i=0;i<count;i++)offsets[i+1]=offsets[i]+width*(ratios.get(i+1)??fallback)+gap;
  const top=(n:number)=>offsets[n-1];
  const height=(n:number)=>offsets[n]-top(n)-gap;
  function at(y:number){
    let lo=1,hi=count;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      if(offsets[mid]-gap/2<=y)lo=mid+1;else hi=mid;
    }
    return lo;
  }
  function anchor(x:number,y:number){
    const n=at(y);
    return {n,u:(x-left)/width,v:(y-top(n))/height(n)};
  }
  return {width,left,top,height,at,anchor,total:offsets[count],zoom};
}
export type Layout=ReturnType<typeof pdfLayout>;

export function flattenOutline(items:OutlineItem[]){
  const rows:{title:string;depth:number;dest:OutlineItem['dest']}[]=[];
  const stack=items.map(item=>({item,depth:0})).reverse();
  while(stack.length){
    const {item,depth}=stack.pop()!;
    rows.push({title:item.title,depth,dest:item.dest});
    for(let i=item.items.length-1;i>=0;i--)stack.push({item:item.items[i],depth:depth+1});
  }
  return rows;
}

// Only resolve local PDF destinations. Never follow outline URLs or actions.
export async function outlineTarget(doc:PDFDocumentProxy,dest:OutlineItem['dest']){
  const target=typeof dest==='string'?await doc.getDestination(dest):dest;
  if(!target?.length||target[0]==null)return;
  const index=typeof target[0]==='number'?target[0]:await doc.getPageIndex(target[0]);
  if(!Number.isInteger(index)||index<0||index>=doc.numPages)return;
  const name=target[1]?.name;
  const y=name==='XYZ'?target[3]:name==='FitH'||name==='FitBH'?target[2]:null;
  let fraction=0;
  if(Number.isFinite(y)){
    const view=(await doc.getPage(index+1)).getViewport({scale:1});
    const [,point]=view.convertToViewportPoint(0,y);
    fraction=Math.max(0,Math.min(1,point/view.height));
  }
  return {number:index+1,fraction};
}
