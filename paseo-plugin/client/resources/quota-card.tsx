import { useContext, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { PluginHostProps } from '@getpaseo/plugin/client';
import { ScrollView } from '../native-components';
import { QuotaContext } from './quota-context';
import { summaryMetrics, type Account, type Metric, type QuotaReader, type QuotaState } from './quota-reader';

const messages = {
  disabled: ['宿主未开启额度', 'Usage disabled on host'], denied: ['没有查看权限', 'Access denied'],
  unsupported: ['当前宿主不支持此范围', 'Scope unavailable on this host'], offline: ['连接中断', 'Disconnected'],
  error: ['额度读取失败', 'Could not load limits'], empty: ['暂无额度报告', 'No reports'],
  manual: ['请在宿主用量页手动更新', 'Refresh manually in host Usage'],
  expired: ['授权已过期', 'Authorization expired'], deferred: ['宿主推迟更新', 'Update deferred'],
};
type CardProps = PluginHostProps & { workspaceId?: string; agentId?: string; zh: boolean; refresh?: number; reader?: QuotaReader };
const when = (time: number) => {
  const t = new Date(time);
  return (t.getMonth() + 1) + '/' + t.getDate() + ' ' + [t.getHours(), t.getMinutes()].map(n => String(n).padStart(2,'0')).join(':');
};
function caption(m: Metric, zh: boolean) {
  if (m.usedOnly) return zh ? '已用' : 'Used';
  const name = m.name.replace('window', zh ? '窗口' : 'Window').replace('balance', zh ? '余额' : 'Balance');
  return ({ '5h': zh ? '5 小时' : '5 hours', week: zh ? '每周' : 'Weekly', month: zh ? '每月' : 'Monthly',
    day: zh ? '每日' : 'Daily' } as Record<string,string>)[name] || name;
}
function amount(m: Metric, zh: boolean) {
  if (m.value == null) return zh ? '暂无数值' : 'No value';
  const unit = ({ credits: zh ? '积分' : 'credits', usd: 'USD', requests: zh ? '次' : 'requests',
    tokens: 'tokens', unknown: zh ? '单位未知' : 'unknown unit' } as Record<string,string>)[m.unit];
  return String(Number(m.value.toFixed(4))) + (m.unit === '%' ? '%' : ' ' + unit);
}
const line = {flexDirection:'row', alignItems:'center'} as const;
function title(a: Account, zh: boolean) {
  const provider = a.provider.startsWith('#') ? (zh?'来源 ':'Source ') + a.provider.slice(1) : a.provider;
  return provider + ' #' + a.number;
}
function Accounts({accounts, now, zh, theme, agentId, reload, refresh}: CardProps & {
  accounts:Account[]; now:number; reload:()=>void;
}) {
  const [page, setPage] = useState(0);
  const [selected, select] = useState<Account>();
  const [detailHeight, setDetailHeight] = useState(0);
  const [detail, move] = useState(0);
  const c = theme.colors;
  const muted = {color:c.foregroundMuted,fontSize:12};
  const value = {color:c.foreground,fontSize:13,fontWeight:'600' as const};
  const pageSize = 3;
  const first = page*pageSize;
  const rows = accounts.slice(first,first+pageSize).map(a=>({a,...summaryMetrics(a.metrics,now)}));
  const fixed = rows.some(row=>row.five || row.week);
  const neutral = (accounts.length===1 && accounts[0].metrics.some(m=>m.usedOnly)) || rows.some(row=>!row.five && !row.week && row.other?.usedOnly);
  const scope = (neutral ? (agentId ? (zh?'会话额度':'Session limits') : (zh?'本机额度':'Host limits')) : agentId ? (zh?'会话剩余':'Session left') : (zh?'本机剩余':'Host left'))
    + (accounts.length>1?' · '+accounts.length+(zh?' 个账号':' accts'):'');
  const action = (text:string, click:()=>void, label=text, disabled=false) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={click}
      style={{minWidth:44,minHeight:44,alignItems:'center',justifyContent:'center'}}>
      <Text style={{color:disabled?c.foregroundMuted:c.foreground,fontSize:text==="‹" || text==="›"?21:13,opacity:disabled?0.45:1}}>{text}</Text>
    </Pressable>;
  const pager = (index:number, pages:number, change:(n:number)=>void) => pages>1 ?
    <View style={line}>
      {action('‹',()=>change(index-1),zh?'上一页':'Previous',index===0)}
      <Text style={muted}>{index+1}/{pages}</Text>
      {action('›',()=>change(index+1),zh?'下一页':'Next',index+1===pages)}
    </View> : null;
  const open = (account:Account) => {move(0);setDetailHeight(0);select(account);};
  const back = () => select(undefined);
  const number = (m?:Metric) => !m ? '—' : m.reset!==null && m.reset<=now ?
    (zh?'待更新':'Expired') : amount(m,zh);
  const single = selected ?? (accounts.length===1 ? accounts[0] : undefined);
  const perDetail = 4;
  const inline = single && summaryMetrics(single.metrics,now);
  const preview = single && inline ? Array.from(new Set([inline.five,inline.week,...single.metrics].filter((m):m is Metric=>!!m))).slice(0,2) : [];
  const shown = selected ? selected.metrics.slice(detail*perDetail,(detail+1)*perDetail) : preview;
  const tone = (m?:Metric) => m?.value===0 && !m.usedOnly && (m.reset===null || m.reset>now) ? c.statusDanger : c.foreground;
  const column = {flex:1,minWidth:0,textAlign:'right' as const};
  return <View>
    <View style={{...line,gap:6,minHeight:44}}>
      {selected && action(zh?'返回':'Back',back)}
      <Text numberOfLines={1} style={{...value,flex:1}}>{selected?title(selected,zh):scope}</Text>
      {selected ? pager(detail,Math.ceil(selected.metrics.length/perDetail),move)
        : pager(page,Math.ceil(accounts.length/pageSize),setPage)}
      {!selected && refresh===undefined && action('↻',reload,zh?'重读额度':'Reload limits')}
    </View>
    {single ? <Pressable accessibilityRole="button" disabled={!!selected} onPress={()=>open(single)}
      key={selected ? 'detail' : 'summary'}
      onLayout={selected && selected.metrics.length>perDetail && detail===0 ?
        event=>setDetailHeight(event.nativeEvent.layout.height) : undefined}
      style={{minHeight:selected && detail ? detailHeight : undefined,padding:10,gap:6,backgroundColor:c.surface1,borderRadius:10,borderWidth:1,borderColor:c.border}}>
      {!selected && <View style={line}>
        <Text numberOfLines={1} style={{...value,flex:1}}>{title(single,zh)}</Text>
        <Text style={muted}>{single.metrics.length>2 ? (zh?'另有 '+(single.metrics.length-2)+' 项':(single.metrics.length-2)+' more') : (zh?'展开明细':'Details')} ›</Text>
      </View>}
      {single.issue && <Text style={muted}>{messages[single.issue][zh?0:1]}{single.retry ? ' · ' + when(single.retry) : ''}</Text>}
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
        {shown.map((m,i)=><View key={i} style={{flexGrow:1,flexBasis:'46%',minWidth:86,gap:3}}>
          <Text style={muted}>{caption(m,zh)}{m.suffix} {m.usedOnly || m.name==='balance' ? '' : (zh?'剩余':'left')}</Text>
          <Text style={{...value,fontSize:16,color:tone(m)}}>{number(m)}</Text>
          {m.unit==='%' && m.value!==null && (m.reset===null || m.reset>now) && <View style={{height:4,borderRadius:2,backgroundColor:c.surface2}}>
            <View style={{height:4,borderRadius:2,width:`${Math.max(0,Math.min(100,m.value))}%`,backgroundColor:m.value<10?c.statusWarning:c.accent}}/>
          </View>}
          {m.reset!==null && <Text style={{...muted,fontSize:11}}>{when(m.reset)} {zh?'重置':'reset'}</Text>}
        </View>)}
      </View>
      {selected && <Text style={{...muted,fontSize:11}}>
        {selected.at ? (zh?'报告时间 ':'Reported ') + when(selected.at) : (zh?'报告时间未知':'Time unknown')}
        {selected.manual ? (zh?' · 仅手动更新':' · Manual updates only') : ''}
      </Text>}
    </Pressable> : <View style={{minHeight:accounts.length>pageSize ? 26+44*pageSize : undefined,backgroundColor:c.surface1,borderRadius:9,paddingHorizontal:8}}>
      <View style={{...line,minHeight:26,paddingRight:17}}>
        <Text style={{...muted,flex:1.7}}>{zh?'账号':'Account'}</Text>
        {fixed ? <>
        <Text style={{...muted,...column}}>{zh?'5 小时':'5 hours'}</Text>
        <Text style={{...muted,...column}}>{zh?'每周':'Weekly'}</Text>
        </> : <Text style={{...muted,...column,flex:2}}>{zh?'额度':'Limits'}</Text>}
      </View>
      {rows.map(({a,five,week,other})=>{
        const otherValue = other ? caption(other,zh) + (other.suffix || '') + (other.usedOnly?' ':' · ') + number(other)
          : a.issue ? messages[a.issue][zh?0:1] : (zh?'等待更新':'Pending');
        const summary = five || week ? (zh?'5 小时 ':'5 hours ') + number(five) + (zh?'，每周 ':' weekly ') + number(week) : otherValue;
        return <Pressable accessibilityRole="button" accessibilityLabel={title(a,zh) + (five || week ? (zh?'，剩余，':', remaining, ') : (zh?'，':', ')) + summary + (zh?'，展开明细':', details')} key={a.number} testID={'ww-account-'+a.number} onPress={()=>open(a)}
          style={{...line,minHeight:44,borderTopWidth:1,borderTopColor:c.border}}>
          <View style={{flex:1.7,minWidth:0}}>
            <Text style={value} numberOfLines={1}>{title(a,zh)}</Text>
            {a.issue && a.metrics.length>0 && <Text style={muted} numberOfLines={1}>{messages[a.issue][zh?0:1]}</Text>}
          </View>
          {five || week ? <>
            <Text style={{...value,...column,color:tone(five)}}>{number(five)}</Text>
            <Text style={{...value,...column,color:tone(week)}}>{number(week)}</Text>
          </> : <Text style={{...value,...column,flex:2}} numberOfLines={2}>
            {otherValue}
          </Text>}
          <Text style={{...muted,width:17,textAlign:'right',fontSize:16}}>›</Text>
        </Pressable>;
      })}
    </View>}
  </View>;
}
export function QuotaCard(props: CardProps) {
  const { host, workspaceId, zh, theme } = props;
  const [local, chooseLocal] = useState(false);
  const agentId = local ? undefined : props.agentId;
  const context = useContext(QuotaContext);
  const reader = props.reader ?? context;
  const [revision, bump] = useState(0);
  const [result, setResult] = useState<QuotaState>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    if (reader) void reader(host.id, workspaceId || '', agentId).then(value => {
      if (active) { setNow(Date.now()); setResult(value); }
    });
    else setResult({accounts:[],issue:'unsupported'});
    return () => { active = false; };
  }, [reader, host.id, workspaceId, agentId, revision, props.refresh]);
  // Expire a visible window locally. No polling or subscription refresh.
  useEffect(() => {
    const nearest = result?.accounts.flatMap(a => a.metrics.map(m=>m.reset || 0)).filter(t=>t>now).sort((a,b)=>a-b)[0];
    if (!nearest) return;
    const timer = setTimeout(()=>setNow(Date.now()), Math.min(2147483647,Math.max(1,nearest-Date.now()+5)));
    return () => clearTimeout(timer);
  }, [result, now]);
  const c=theme.colors;
  return <View testID="ww-quota-card" style={{gap:6}}>
    {!result?.accounts.length && <View style={{flexDirection:'row',alignItems:'center',gap:8,minHeight:42}}>
      <Text style={{flex:1,color:c.foreground,fontSize:13,fontWeight:'600'}}>{agentId ? (zh?'会话账号额度':'Session account limits') : (zh?'本机账号额度':'Host account limits')}</Text>
      {result && props.refresh===undefined && <Pressable accessibilityRole="button" onPress={()=>bump(n=>n+1)} style={{minHeight:36,justifyContent:'center'}}>
        <Text style={{color:c.foreground,fontSize:12}}>{zh?'重读额度':'Reload limits'}</Text>
      </Pressable>}
    </View>}
    {!result || result.issue ? <Text style={{color:c.foregroundMuted,fontSize:13}}>{result?.issue ? messages[result.issue][zh?0:1] : zh?'读取额度中…':'Loading limits…'}</Text> : null}
    {(local || (agentId && (result?.issue==='unsupported' || result?.issue==='empty'))) &&
      <Pressable accessibilityRole="button" onPress={()=>{setResult(undefined);chooseLocal(!local);}} style={{minHeight:42,justifyContent:'center'}}>
        <Text style={{color:c.foreground,fontSize:13}}>{local ? (zh?'返回会话额度':'Session limits') : (zh?'查看本机额度':'View host limits')}</Text>
      </Pressable>}
    {!!result?.accounts.length && <Accounts {...props} agentId={agentId} accounts={result.accounts} now={now} key={revision} reload={()=>bump(n=>n+1)}/>}
  </View>;
}
export function HostLimits(props: CardProps) {
  const [expanded, toggle] = useState(false);
  const c = props.theme.colors;
  return <View style={{maxHeight:'50%',borderBottomColor:c.border,borderBottomWidth:1}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded}} onPress={()=>toggle(!expanded)}
      style={{minHeight:36,justifyContent:'center',paddingHorizontal:12}}>
      <Text style={{fontSize:13,color:c.foregroundMuted}}>{props.zh?'本机额度':'Host limits'} {expanded?'⌃':'⌄'}</Text>
    </Pressable>
    {expanded && <ScrollView style={{flexShrink:1}} contentContainerStyle={{paddingHorizontal:12,paddingBottom:10}}>
      <QuotaCard {...props}/>
    </ScrollView>}
  </View>;
}
