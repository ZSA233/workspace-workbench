type File={workspaceName:string;path:string};

/** Only pay for disambiguation when there is a name collision. For the
 * 16 open tabs, prefer the shortest distinguishing directory suffix. */
export function documentTabLabels(files:File[]){
  const paths=files.map(file=>file.path.split('/'));
  return paths.map((parts,index)=>{
    const name=parts.at(-1)!;
    const peers=paths.filter((other,i)=>i!==index&&other.at(-1)===name);
    if(!peers.length)return {name};
    for(let n=2;n<=parts.length;n++){
      const suffix=parts.slice(-n).join('/');
      if(peers.every(other=>other.slice(-n).join('/')!==suffix))return {name,hint:parts.slice(-n,-1).join('/')};
    }
    return {name,hint:files[index].workspaceName};
  });
}
