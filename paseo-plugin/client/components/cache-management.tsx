import { workbenchTones } from '../theme';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { cacheLabel, cacheTaskActive, type CacheScope } from '../../shared/cache-management';
import { Icon, ScrollView } from '../native-components';
import { useWorkbenchLocale } from '../i18n';
import { cacheBytes, cacheUsageText, measurementStatus, rankByUsage } from '../cache-presentation';
import type { useCacheManagement } from '../use-cache-management';
import { IconButton } from './icon-button';
import { CacheWorkspaceList } from './cache-workspace-list';
import { EmptyState } from './empty-state';
import { CopyValue, Meter, Pair, RButton, ResourceDrawer, RText, Rule, type ResourceTheme } from '../resources/ui';

type Cache=ReturnType<typeof useCacheManagement>;
type Inspector = 'info' | 'all' | CacheScope | { resource: string } | { workspace: string };
export function CacheManagementPanel({cache,theme,mobile=false}:{cache:Cache;theme:ResourceTheme;mobile?:boolean}){
 const locale=useWorkbenchLocale(),zh=locale==='zh-CN',c=theme.colors;
 const tones = workbenchTones(c);
 const [trail,setTrail] = useState<Inspector[]>([]);
 const selected = trail.at(-1);
 const show = (entry: Inspector) => setTrail([entry]);
 const inspect = (entry: Inspector) => setTrail(previous => [...previous,entry]);
 const back = trail.length > 1 ? () => setTrail(previous => previous.slice(0,-1)) : undefined;
 const [search,setSearch]=useState(''),[ascending,setAscending]=useState(false);
 const resources=cache.data?.resources||[],workspaces=cache.data?.workspaces||[];
 // The active drawer must follow invalidations and fresh measurements.
 // Keep only its identity so a removed or replaced target cannot be cleaned.
 const inspector = selected && typeof selected !== 'string'
   ? 'resource' in selected ? resources.find(row => row.id === selected.resource)
     : workspaces.find(row => row.instance === selected.workspace)
   : selected;
 const ranked=useMemo(()=>rankByUsage(workspaces),[workspaces]);
 const scopes=useMemo(()=>(['project','global','workspace'] as const).map(scope=>{const rows=resources.filter(r=>r.scope===scope);return{scope,rows,bytes:rows.some(r=>r.usage.bytes!==null)?rows.reduce((n,r)=>n+(r.usage.uniqueBytes??r.usage.bytes??0),0):null};}).filter(g=>g.rows.length),[resources]);
 const scopeLabel=(scope:string)=>zh?({project:'项目共享缓存',global:'全局共享缓存',workspace:'工作区专属缓存'} as Record<string,string>)[scope]:({project:'Project shared caches',global:'Global shared caches',workspace:'Workspace caches'} as Record<string,string>)[scope];
 const title=inspector==='info'?(zh?'空间详情':'Space details'):inspector==='all'?(zh?'全部工作区':'All Workspaces'):typeof inspector==='string'?scopeLabel(inspector):inspector&&'providerId'in inspector?cacheLabel(inspector.kindLabel,locale):inspector?.displayName||'';
 const resource=inspector&&typeof inspector!=='string'&&'providerId'in inspector?inspector:null;
 const workspace=inspector&&typeof inspector!=='string'&&'resourceIds'in inspector?inspector:null;
 const preview=cache.preview,usage=preview?.resource.usage;
 const empty = !resources.length && !workspaces.length && cache.data?.totalBytes == null && cache.data?.workspaceTotalBytes == null;
 const incomplete=resources.some(r=>r.usage.bytes===null);
 const total=incomplete&&!(cache.data?.totalBytes)?null:cache.data?.totalBytes??null,maxScope=Math.max(1,...scopes.map(g=>g.bytes||0));
 const row=(key:string,label:string,bytes:number|null,press:()=>void,icon?:string,sub?:string,max=1)=> <Pressable key={key} testID={`resource-row-${key}`} accessibilityRole="button" onPress={press} style={({hovered,pressed}:any)=>({minHeight:mobile?48:icon?49:39,paddingHorizontal:mobile?3:10,paddingVertical:7,flexDirection:'row',alignItems:'center',gap:mobile?9:16,borderBottomWidth:1,borderColor:c.border,backgroundColor:pressed||key===(preview?.resource.scope||(typeof inspector==='string'?inspector:inspector&&'scope'in inspector?inspector.scope:null))?tones.selected:hovered?tones.hover:'transparent'})}>
  <Icon name={icon||'ChevronRight'} size={icon?18:14} color={icon?tones.blue:c.foregroundMuted}/><View style={{flex:1,minWidth:0}}><Text numberOfLines={1} style={{color:c.foreground,fontSize:13,fontWeight:icon?'600':'400'}}>{label}</Text>{sub?<RText theme={theme} muted size={12}>{sub}</RText>:null}</View>
  {!mobile?<View style={{width:'32%',maxWidth:350}}><Meter theme={theme} value={bytes} max={max}/></View>:null}<View style={{minWidth:mobile?64:80,alignItems:'flex-end'}}><RText theme={theme} size={13}>{cacheBytes(bytes)}</RText></View>{icon?<Icon name="ChevronRight" size={18} color={c.foregroundMuted}/>:null}
 </Pressable>;
 return <View testID="workbench-cache-panel" style={{flex:1,minHeight:0}}><ScrollView style={{flex:1}} contentContainerStyle={{padding:16,paddingBottom:26,flexGrow:1}}>
  <View style={{flexDirection:'row',alignItems:'center',gap:8,marginBottom:10}}><RText theme={theme} size={15} bold>{zh?'项目占用':'Project storage'}</RText><View style={{flex:1}}/>{!mobile&&cache.data?.observedAt?<RText theme={theme} size={12} muted>{zh?'最近测量：':'Measured: '}{new Date(cache.data.observedAt).toLocaleString(locale)}</RText>:null}<IconButton label={zh?'空间详情':'Space details'} icon="Info" color={cache.error?c.statusWarning:c.foregroundMuted} touch={mobile} onPress={()=>show('info')}/></View>
  {empty ? <EmptyState colors={c} icon="Database" warning={!!cache.error}
    title={cache.error ? (zh ? '无法读取空间统计' : 'Storage measurements unavailable')
      : cache.loading || cacheTaskActive(cache.data?.task) ? (zh ? '正在统计空间占用…' : 'Measuring storage…')
      : (zh ? '暂无空间统计' : 'No storage measurements')}
    detail={zh ? '统计共享缓存和工作区目录' : 'Inspect shared caches and workspace directories.'}>
    <RButton theme={theme} label={zh ? '查看统计选项' : 'Measurement options'} onPress={() => show('info')}/>
  </EmptyState> : <>
  <View style={{flexDirection:'row',paddingVertical:12,paddingHorizontal:16,backgroundColor:c.surface1,borderRadius:6,marginBottom:16}}>
   {[{label:zh?'缓存占用':'Cache usage',value:total},{label:zh?'工作区目录':'Workspace directories',value:cache.data?.workspaceTotalBytes??null}].map((item,i)=><View key={item.label} style={{flex:1,paddingLeft:i?mobile?12:20:0,borderLeftWidth:i?1:0,borderColor:c.border,gap:4}}><View style={{flexDirection:'row',alignItems:'center',gap:7}}>
     {!mobile && <Icon name={i ? 'Folder' : 'Database'} size={15} color={tones.blue}/>}
     <RText theme={theme} size={12} muted>{item.label}</RText>
   </View>
   {item.value === null ? <RText theme={theme} size={14} muted>{cache.loading ? (zh?'读取中…':'Loading…') : (zh?'暂无测量':'No measurement')}</RText>
     : <RText theme={theme} size={mobile?20:24} bold>{i===0&&incomplete?`≥ ${cacheBytes(item.value)}`:cacheBytes(item.value)}</RText>}</View>)}
  </View>
  <RText theme={theme} size={14} bold>{zh?'缓存':'Caches'}</RText><View style={{borderTopWidth:1,borderColor:c.border,marginTop:9}}>{scopes.map(g=>row(g.scope,scopeLabel(g.scope),g.bytes,()=>show(g.scope),g.scope==='global'?'Globe':g.scope==='workspace'?'Folder':'Layers',zh?(g.scope==='global'?'本机共享':g.scope==='project'?'当前项目':`${g.rows.length} 项`):g.scope,maxScope))}{!scopes.length?<View style={{paddingVertical:13}}><RText theme={theme} muted>{cache.loading?(zh?'正在读取…':'Loading…'):(zh?'暂无缓存记录':'No caches recorded')}</RText></View>:null}</View>
  <View style={{flexDirection:'row',gap:12,alignItems:'center',marginTop:14,marginBottom:5}}><View style={{flex:1}}><RText theme={theme} size={14} bold>{zh?'工作区占用':'Largest Workspaces'}</RText></View><Pressable accessibilityRole="button" onPress={()=>{setSearch('');show('all');}} style={{minHeight:44,justifyContent:'center'}}><Text style={{fontSize:13,color:c.accent}}>{zh?'查看全部':'View all'} {workspaces.length}</Text></Pressable></View>
  <View style={{borderWidth:1,borderColor:c.border,borderRadius:6,overflow:'hidden'}}>{!mobile && !!workspaces.length?<View style={{flexDirection:'row',paddingLeft:38,paddingRight:10,paddingVertical:7,backgroundColor:c.surface1}}><View style={{flex:1}}><RText theme={theme} muted size={12}>{zh?'工作区':'Workspace'}</RText></View><RText theme={theme} muted size={12}>{zh?'目录占用':'Directory usage'}</RText></View>:null}{ranked.slice(0,3).map(w=>row(w.instance,w.displayName,w.usage.bytes,()=>show({ workspace: w.instance }),undefined,undefined,ranked[0]?.usage.bytes||1))}{!workspaces.length?<View style={{padding:12}}><RText theme={theme} muted>{zh?'暂无工作区统计':'No Workspace measurements'}</RText></View>:null}</View>
  </>}
 </ScrollView>
 {inspector&&!preview?<ResourceDrawer title={title} mobile={mobile} theme={theme} onClose={()=>setTrail([])}
   onBack={back} scrollable={inspector!=='all'}
   onEscape={inspector==='all' && search ? ()=>setSearch('') : undefined}
   footer={resource?<RButton label={cacheLabel(resource.cleanup.label,locale)} theme={theme} disabled={!resource.cleanup.available||cache.busy} onPress={()=>{void cache.inspectCleanup(resource.id);}}/>:undefined}>
   {inspector==='all' && <CacheWorkspaceList theme={theme} ranked={ranked}
     search={search} ascending={ascending} onSearch={setSearch} onSort={()=>setAscending(value=>!value)}
     onOpen={instance=>inspect({workspace:instance})}/>}
   {typeof inspector==='string'&&['project','global','workspace'].includes(inspector)?resources.filter(r=>r.scope===inspector).map(r=><View key={r.id}>{row(r.id,cacheLabel(r.kindLabel,locale),r.usage.bytes,()=>inspect({ resource: r.id }))}</View>):null}
   {resource?<><RText theme={theme} size={28} bold>{cacheUsageText(resource.usage,zh)}</RText><Rule theme={theme}/><Pair label={zh?'范围':'Scope'} theme={theme}>{scopeLabel(resource.scope)}</Pair><Pair label={zh?'工作区':'Workspace'} theme={theme}>{[...new Set(resource.references.map(r=>r.displayName))].join('、')||'—'}</Pair>{resource.paths.map(path=><DirectoryPath key={path} value={path} theme={theme}/>)}<Pair label={zh?'最近统计':'Measured'} theme={theme}>{resource.usage.observedAt?new Date(resource.usage.observedAt).toLocaleString(locale):'—'}</Pair><Pair label={zh?'统计状态':'State'} theme={theme}>{measurementStatus(resource.usage,zh)}</Pair>{resource.usage.error?<RText theme={theme} muted>{resource.usage.error}</RText>:null}{!resource.cleanup.available&&resource.cleanup.reason?<RText theme={theme} muted>{resource.cleanup.reason}</RText>:null}</>:null}
   {workspace?<><RText theme={theme} size={28} bold>{cacheUsageText(workspace.usage,zh)}</RText><Rule theme={theme}/><DirectoryPath value={workspace.path} theme={theme}/><Pair label={zh?'最近统计':'Measured'} theme={theme}>{workspace.usage.observedAt?new Date(workspace.usage.observedAt).toLocaleString(locale):'—'}</Pair><Pair label={zh?'统计状态':'State'} theme={theme}>{measurementStatus(workspace.usage,zh)}</Pair>{resources.filter(r=>workspace.resourceIds.includes(r.id)).map(r=>row(r.id,`${cacheLabel(r.kindLabel,locale)} · ${scopeLabel(r.scope)}`,r.usage.bytes,()=>inspect({ resource: r.id })))}{workspace.usage.error?<RText theme={theme} muted>{workspace.usage.error}</RText>:null}</>:null}
   {(resource?.usage.invalidatedAt != null || workspace?.usage.invalidatedAt != null) && <RButton
     label={zh?'刷新统计':'Refresh measurements'} theme={theme} disabled={cacheTaskActive(cache.data?.task)}
     onPress={()=>{void cache.scan();}}/>}
   {inspector==='info'?<><Pair label={zh?'最近测量':'Measured'} theme={theme}>{cache.data?.observedAt?new Date(cache.data.observedAt).toLocaleString(locale):'—'}</Pair><Pair label={zh?'任务状态':'Task'} theme={theme}>{cache.task?`${cache.task.kind} · ${cache.task.state} · ${cache.task.completed}/${cache.task.total}`:'—'}</Pair><RText theme={theme} muted size={12}>{zh?'占用为估算值，共享缓存只计一次。缓存与工作区目录可能重叠。':'Allocated usage estimates; shared caches counted once. Cache and Workspace totals can overlap.'}</RText>{cache.data?.totalsEstimated?<RText theme={theme} muted size={12}>{zh?'合计来自不同时间的统计。':'Totals combine measurements from different times.'}</RText>:null}<Rule theme={theme}/><View style={{gap:12}}><RButton theme={theme} label={zh?'刷新统计':'Refresh measurements'} onPress={()=>{void cache.scan();}}/><RButton theme={theme} label={zh?'全量重新统计':'Rescan all'} onPress={()=>{void cache.scan(true);}}/>{cacheTaskActive(cache.data?.task)&&cache.data?.task?.kind==='scan'?<RButton theme={theme} label={zh?'取消统计':'Cancel measurement'} onPress={()=>{void cache.cancelScan();}}/>:null}</View>{cache.uncertain?<><Rule theme={theme}/><RText theme={theme} muted>{zh?'清理结果待核对，不会重复提交。':'Cleanup result unconfirmed; it will not be repeated.'}</RText><RButton theme={theme} label={zh?'核对操作状态':'Check operation'} onPress={()=>{void cache.checkReceipt();}}/></>:null}{[cache.error,cache.task?.error,...(cache.data?.errors||[])].filter(Boolean).map((error,i)=><RText key={i} theme={theme} muted>{error}</RText>)}</>:null}
 </ResourceDrawer>:null}
 {preview?<ResourceDrawer title={zh?'清理预览':'Cleanup preview'} mobile={mobile} theme={theme} onClose={()=>{if(!cache.busy)cache.closePreview();}} footer={<><RButton theme={theme} label={zh?'取消':'Cancel'} disabled={cache.busy} onPress={cache.closePreview}/><RButton id="cache-confirm-cleanup" theme={theme} primary label={cache.busy?(zh?'正在提交…':'Submitting…'):(zh?'确认清理':'Confirm cleanup')} disabled={cache.busy} onPress={()=>{void cache.confirmCleanup();}}/></>}>
  <RText theme={theme} muted>{scopeLabel(preview.resource.scope)} › {cacheLabel(preview.resource.kindLabel,locale)}</RText><View style={{marginTop:20}}><RText theme={theme} size={32} bold>{usage?.state==='ready'?cacheBytes(usage.bytes):'—'}</RText><RText theme={theme} muted size={12}>{zh?'预计释放 · 估算':'Estimated reclaim'}</RText></View><Rule theme={theme}/><Pair label={zh?'清理对象':'Resource'} theme={theme}>{cacheLabel(preview.resource.kindLabel,locale)}</Pair><Pair label={zh?'已知引用':'Known references'} theme={theme}>{`${new Set(preview.resource.references.map(r=>r.projectConfig+'\0'+r.workspaceId)).size} Workspace`}</Pair>{preview.resource.paths.map(path=><DirectoryPath key={path} value={path} theme={theme}/>)}<Pair label={zh?'执行方式':'Action'} theme={theme}>{preview.resource.cleanup.command||cacheLabel(preview.resource.cleanup.label,locale)}</Pair><Pair label={zh?'最近统计':'Measured'} theme={theme}>{usage?.observedAt?new Date(usage.observedAt).toLocaleString(locale):'—'}</Pair><Rule theme={theme}/><RText theme={theme} size={18} bold>{zh?'清理后':'After cleanup'}</RText><Pair label={zh?'缓存':'Caches'} theme={theme}>{zh?'按需重建':'Rebuilt on demand'}</Pair><Pair label={zh?'源码与提交':'Source & commits'} theme={theme}>{zh?'保留':'Preserved'}</Pair>{preview.resource.scope==='global'?<RText theme={theme} muted size={12}>{zh?'本机其他项目也可能引用此全局缓存。':'Other local projects may reference this global cache.'}</RText>:null}{cache.error?<RText theme={theme} muted>{cache.error}</RText>:null}
 </ResourceDrawer>:null}
 </View>;
}


function DirectoryPath({ value, theme }: { value: string; theme: ResourceTheme }) {
  const zh = useWorkbenchLocale() === 'zh-CN';
  return (
    <View style={{ paddingVertical: 7, gap: 3 }}>
      <RText theme={theme} size={12} muted>{zh ? '目录' : 'Directory'}</RText>
      <CopyValue value={value} theme={theme}/>
    </View>
  );
}
