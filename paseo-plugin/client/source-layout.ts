import {rowAtOffset} from './diff-scroll-model.ts';

export type SourcePosition={row:number;within:number};
export const sourceGutter=64;

/** Estimate only unseen rows. Measured heights account for word breaks, tabs
 * and mixed scripts. Supplying offsets also lets a virtual list reach a row
 * beyond the last measured batch without rendering every preceding line. */
export function sourceLayout(lines:string[],width:number,fontSize:number,wrap:boolean,measured:Record<string,number>){
  const lineHeight=fontSize+8,columns=Math.max(1,Math.floor((width-sourceGutter)/(fontSize*.61)));
  const offsets:number[]=[],lengths:number[]=[];
  let contentHeight=0;
  if(wrap){
    for(let i=0;i<lines.length;i++){
      const height=measured[i]??lineHeight*Math.max(1,Math.ceil(lines[i].length/columns));
      offsets.push(contentHeight);lengths.push(height);contentHeight+=height;
    }
  }
  const metrics={offsets,lengths,contentHeight};
  const start=(row:number)=>wrap?offsets[row]:row*lineHeight;
  const height=(row:number)=>wrap?lengths[row]:lineHeight;
  function anchor(y:number):SourcePosition{
    const row=wrap?rowAtOffset(metrics,y):Math.min(lines.length-1,Math.max(0,Math.floor(y/lineHeight)));
    return {row,within:Math.max(0,y-start(row))};
  }
  function offset(position?:SourcePosition){
    if(!position||position.row>=lines.length)return 0;
    return start(position.row)+Math.min(position.within,height(position.row)-1);
  }
  function item(_:unknown,index:number){return {index,length:height(index),offset:start(index)};}
  return {anchor,offset,item};
}
