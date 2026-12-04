/** Content produced by an Agent often lives in .workspace/design or reports.
 * The manifest and private material remain metadata; the container's name alone
 * does not make all of its documents internal. File mutations keep their own
 * stricter policy in FileRoots. */
export function htmlPreviewPathProtected(parts:string[]):boolean {
  return parts.some((part,index)=>{
    const name=part.toLowerCase();
    return ['.git','.paseo','.workspace-workbench'].includes(name)||name.startsWith('.workbench-transfer-')||
      name==='.workspace'&&['manifest.json','private'].includes(parts[index+1]?.toLowerCase());
  });
}
