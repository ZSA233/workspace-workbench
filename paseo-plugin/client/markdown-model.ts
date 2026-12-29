import type {MarkdownNode} from '../shared/document.ts';

export type MarkdownBlock=Omit<MarkdownNode,'children'>&{nodes:MarkdownBlock[];anchor?:string};
export type MarkdownHeading={title:string;anchor:string;depth:number};

function headingId(title:string){
  return title.trim().toLowerCase().replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^\x60{|}~，。！？：；（）【】《》]/g,'').replace(/\s/g,'-');
}
export function decodeAnchor(fragment:string){
  try{return decodeURIComponent(fragment).toLowerCase();}catch{return '';}
}

/** Convert the bounded server token stream once. IDs stay local to this document. */
export function markdownModel(tokens:MarkdownNode[]){
  const headings:MarkdownHeading[]=[],used=new Set<string>();
  function build(values:MarkdownNode[]){
    const root:MarkdownBlock[]=[],stack=[root];
    for(const token of values){
      if(token.level===-1){if(stack.length>1)stack.pop();continue;}
      const {children,...rest}=token;
      const node:MarkdownBlock={...rest,nodes:children?build(children):[]};
      stack[stack.length-1].push(node);
      if(token.level===1)stack.push(node.nodes);
    }
    return root;
  }
  const blocks=build(tokens);
  for(const block of blocks){
    if(block.type!=='heading_open')continue;
    const title=block.nodes.map(n=>n.content).join('').trim();
    if(!title)continue;
    const base=headingId(title);
    let anchor=base,index=0;
    while(used.has(anchor))anchor=base+'-'+(++index);
    used.add(anchor);
    block.anchor=anchor;
    headings.push({anchor,title,depth:Number(block.tag.slice(1))||1});
  }
  return {blocks,headings};
}
export type MarkdownModel=ReturnType<typeof markdownModel>;

/** GFM tables have one header row. Give each column room for a short label
 * and let the horizontal scroller expand only if the columns really need it. */
export function tableWidth(table:MarkdownBlock,fontSize:number){
  const row=table.nodes.find(node=>node.type==='thead_open')?.nodes[0];
  const count=row?.nodes.length??1;
  return count*Math.max(78,fontSize*5.5+8)+2;
}
