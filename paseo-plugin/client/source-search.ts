type Row={line:number;first:number;columns:number[]};

/** Only search the loaded window. Keep offsets in UTF-16 for syntax ranges.
 * Dense queries allocate numbers, not a result object for every character. */
export function findSourceMatches(lines:string[],query:string){
  const rows:Row[]=[];
  let count=0;
  if(query){
    const pattern=new RegExp(query.replace(/[.*+?^$()|{}[\]\\]/g,'\\$&'),'giu');
    lines.forEach((text,line)=>{
      let row:Row|undefined;
      for(let hit=pattern.exec(text);hit;hit=pattern.exec(text)){
        if(!row){row={line,first:count,columns:[]};rows.push(row);}
        row.columns.push(hit.index);count++;
      }
    });
  }
  function at(index:number){
    if(index<0||index>=count)return;
    let lo=0,hi=rows.length;
    while(lo+1<hi){
      const mid=(lo+hi)>>1;
      if(rows[mid].first>index)hi=mid;else lo=mid;
    }
    const row=rows[lo],start=row.columns[index-row.first];
    return {line:row.line,range:[start,start+query.length] as const};
  }
  return {count,at};
}
