// Protocol v1 also sends preview restrictions in the warnings array. Keep
// older snapshots readable without counting those restrictions as failed I/O.
const restrictions = new Map([
  ['Page navigation is unavailable in file preview', '文件预览不支持跨页跳转。'],
  ['Omitted link resource', '预览已忽略不支持的 link 标签。'],
  ['JavaScript modules require a project preview', '请运行原项目以加载 JavaScript 模块。'],
]);
const translations = new Map([
  ['Blocked resource', '已拦截外部或无效的资源地址'],
  ['Unsupported resource', '不支持的资源类型'],
  ['Unavailable resource', '无法读取资源'],
  ['Circular CSS import', '样式表循环引用'],
  ['Dependency depth exceeded', '资源引用层级超限'],
  ['Unsupported CSS import', '不支持的样式表引用'],
  ['Invalid inline CSS', '内嵌样式无效'],
  ['Invalid style attribute', '元素的样式属性无效'],
  ['Omitted element', '预览已忽略元素'],
]);

export function htmlPreviewNotices(warnings:string[],zh:boolean){
  const failures:string[]=[],limits:string[]=[];
  for(const warning of warnings){
    const separator=warning.indexOf(': ');
    const kind=separator<0?warning:warning.slice(0,separator);
    const label=restrictions.get(kind)??translations.get(kind);
    const message=zh&&label?label+(separator<0?'':'：'+warning.slice(separator+2)):warning;
    if(restrictions.has(kind)||kind==='Omitted element')limits.push(message);
    else failures.push(message);
  }
  const title=[
    failures.length?(zh?`部分资源未加载（${failures.length}）`:`Some resources unavailable (${failures.length})`):'',
    limits.length?(zh?'预览限制':'Preview limitations'):'',
  ].filter(Boolean).join(' · ');
  return {title,detail:[...failures,...limits].join('\n')};
}
