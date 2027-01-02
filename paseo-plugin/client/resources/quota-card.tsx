import { useContext, useEffect, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { PluginHostProps } from '@getpaseo/plugin/client';
import { workbenchTones } from '../theme';
import { QuotaRing } from './quota-ring';
import { Icon, Modal } from '../native-components';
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
function amount(m: Metric, zh: boolean, compact = false) {
  if (m.value == null) return '—';
  if (m.unit === '%') {
    const v = m.value;
    if (compact) {
      if (v>0 && v<0.1) return '<0.1%';
      if (v>99.9 && v<100) return '>99.9%';
      return Number(v.toFixed(1))+'%';
    }
    // Ignore transport noise without rounding a small balance to zero or full.
    const precise = Number(v.toFixed(9));
    return (precise===0 || precise===100 ? v : precise)+'%';
  }
  const unit = ({ credits: zh ? '积分' : 'credits', usd: 'USD', requests: zh ? '次' : 'requests',
    tokens: 'tokens', unknown: zh ? '单位未知' : 'unknown unit' } as Record<string,string>)[m.unit];
  return String(Number(m.value.toFixed(4))) + ' ' + unit;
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
  const scopeName = (neutral ? (agentId ? (zh?'会话额度':'Session limits') : (zh?'本机额度':'Host limits')) : agentId ? (zh?'会话剩余':'Session left') : (zh?'本机剩余':'Host left'));
  const scope = scopeName + (accounts.length>1?' · '+accounts.length+(zh?' 个账号':' accts'):'');
  const action = (icon:string, click:()=>void, label:string, disabled=false) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={click}
      style={{minWidth:44,minHeight:44,alignItems:'center',justifyContent:'center'}}>
      <Icon name={icon} color={disabled?c.border:c.foreground} size={18}/>
    </Pressable>;
  const pager = (index:number, pages:number, change:(n:number)=>void) => pages>1 ?
    <View style={line}>
      {action('ChevronLeft',()=>change(index-1),zh?'上一页':'Previous',index===0)}
      <Text style={muted}>{index+1}/{pages}</Text>
      {action('ChevronRight',()=>change(index+1),zh?'下一页':'Next',index+1===pages)}
    </View> : null;
  const open = (account:Account) => {move(0);setDetailHeight(0);select(account);};
  const back = () => select(undefined);
  const number = (m?:Metric, compact=false) => !m ? '—' : m.reset!==null && m.reset<=now ?
    (zh?'待更新':'Expired') : amount(m,zh,compact);
  const single = selected ?? (accounts.length===1 ? accounts[0] : undefined);
  const perDetail = 4;
  const inline = single && summaryMetrics(single.metrics,now);
  const preview = single && inline ? Array.from(new Set([inline.five,inline.week,...single.metrics].filter((m):m is Metric=>!!m))).slice(0,2) : [];
  const shown = selected ? selected.metrics.slice(detail*perDetail,(detail+1)*perDetail) : preview;
  const tone = (m?:Metric) => m?.value===0 && !m.usedOnly && (m.reset===null || m.reset>now) ? c.statusDanger : c.foreground;
  const ring = (m:Metric|undefined, size:number) =>
    Platform.OS==='web' && m?.unit==='%' && m.value!==null && (m.reset===null || m.reset>now) ?
      <QuotaRing overview theme={theme} value={m.value} size={size}/> : null;
  const column = {flex:1,minWidth:0,textAlign:'center' as const};
  const cell = (m?:Metric) => <View style={{...line,flex:1,minWidth:0,justifyContent:'center'}}>
    <View style={{...line,width:77,maxWidth:'100%',gap:4}}>
    {ring(m,18)}
    <Text numberOfLines={1} adjustsFontSizeToFit style={{...value,fontSize:number(m,true).length>5?12.5:14,color:tone(m),flexShrink:1}}>{number(m,true)}</Text>
    </View>
  </View>;
  const compact = refresh!==undefined && accounts.length<=pageSize;
  const more = single ? single.metrics.length-2 : 0;
  return <View style={{paddingHorizontal:10,paddingBottom:6,borderRadius:14,backgroundColor:workbenchTones(c).hover}}>
    {(selected || !compact) && <View style={{...line,gap:4,minHeight:44}}>
      {selected && action('ChevronLeft',back,zh?'返回':'Back')}
      <Text numberOfLines={1} style={{...value,flex:1}}>{selected?title(selected,zh):scope}</Text>
      {selected ? pager(detail,Math.ceil(selected.metrics.length/perDetail),move)
        : pager(page,Math.ceil(accounts.length/pageSize),setPage)}
      {!selected && refresh===undefined && action('RefreshCw',reload,zh?'重读额度':'Reload limits')}
    </View>}
    {single ? <Pressable accessibilityRole="button" disabled={!!selected} onPress={()=>open(single)}
      accessibilityLabel={selected?undefined:[scope,title(single,zh),...shown.map(m=>caption(m,zh)+number(m)),zh?'展开明细':'Details'].join(', ')}
      key={selected ? 'detail' : 'summary'}
      onLayout={selected && selected.metrics.length>perDetail && detail===0 ?
        event=>setDetailHeight(event.nativeEvent.layout.height) : undefined}
      style={{minHeight:selected && detail ? detailHeight : undefined,gap:8,paddingBottom:7}}>
      {!selected && <View style={{...line,minHeight:34,gap:6}}>
        {compact && <Text style={muted}>{scope}</Text>}
        <Text numberOfLines={1} style={{...value,flex:1}}>{title(single,zh)}</Text>
        {more>0 && <Text style={muted}>+{more}</Text>}
        <Icon name="ChevronRight" size={15} color={c.foregroundMuted}/>
      </View>}
      {single.issue && <Text style={muted}>{messages[single.issue][zh?0:1]}{single.retry ? ' · ' + when(single.retry) : ''}</Text>}
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:10}}>
        {shown.map((m,i)=><View key={i} style={{...line,flexGrow:1,flexBasis:'46%',minWidth:100,gap:8}}>
          {ring(m,34)}
          <View style={{flex:1,gap:2}}>
            <Text style={muted}>{caption(m,zh)}{m.suffix}</Text>
            <Text style={{...value,fontSize:number(m).length>7?16:18,color:tone(m)}}>{number(m)}</Text>
            {m.reset!==null && <Text style={{...muted,fontSize:11}} accessibilityLabel={when(m.reset)+(zh?' 重置':' reset')}>{when(m.reset)}</Text>}
          </View>
        </View>)}
      </View>
      {selected && <Text style={{...muted,fontSize:11}}>
        {selected.at ? (zh?'报告时间 ':'Reported ') + when(selected.at) : (zh?'报告时间未知':'Time unknown')}
        {selected.manual ? (zh?' · 仅手动更新':' · Manual updates only') : ''}
      </Text>}
    </Pressable> : <View style={{minHeight:accounts.length>pageSize ? 28+44*pageSize : undefined}}>
      <View style={{...line,minHeight:compact?34:28,paddingRight:15}}>
        <Text style={{...muted,flex:1.32}}>{compact ? scopeName : zh?'账号':'Account'}</Text>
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
          style={{...line,minHeight:44}}>
          <View style={{flex:1.32,minWidth:0}}>
            <Text style={{...value,fontSize:title(a,zh).length>11?12:13,marginRight:5}} numberOfLines={1}>{title(a,zh)}</Text>
            {a.issue && a.metrics.length>0 && <Text style={muted} numberOfLines={1}>{messages[a.issue][zh?0:1]}</Text>}
          </View>
          {five || week ? <>{cell(five)}{cell(week)}</> :
            <View style={{...line,flex:2,gap:6,justifyContent:'center'}}>
              {ring(other,18)}
              <Text style={{...value,flexShrink:1,color:tone(other)}} numberOfLines={2}>{other && other.unit==='%' ? caption(other,zh)+(other.suffix || '')+' · '+number(other,true) : otherValue}</Text>
            </View>}
          <Icon name="ChevronRight" size={15} color={c.foregroundMuted}/>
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
  const changeScope = (local || (agentId && (result?.issue==='unsupported' || result?.issue==='empty'))) ?
    <Pressable accessibilityRole="button" onPress={()=>{setResult(undefined);chooseLocal(!local);}} style={{...line,minHeight:44,gap:4}}>
      <Text style={{color:c.foreground,fontSize:13}}>{local ? (zh?'返回会话额度':'Session limits') : (zh?'查看本机额度':'View host limits')}</Text>
      <Icon name="ChevronRight" size={14} color={c.foregroundMuted}/>
    </Pressable> : null;
  return <View testID="ww-quota-card" style={{gap:6}}>
    {!result?.accounts.length ? <View style={{...line,gap:8,padding:10,borderRadius:14,backgroundColor:workbenchTones(c).hover}}>
      <View style={{flex:1,gap:4}}>
        <Text style={{color:c.foreground,fontSize:13,fontWeight:'600'}}>{agentId ? (zh?'会话额度':'Session limits') : (zh?'本机额度':'Host limits')}</Text>
        <Text style={{color:c.foregroundMuted,fontSize:12}}>{result?.issue ? messages[result.issue][zh?0:1] : zh?'读取额度中…':'Loading limits…'}</Text>
      </View>
      {changeScope}
      {result && props.refresh===undefined && <Pressable accessibilityRole="button" accessibilityLabel={zh?'重读额度':'Reload limits'}
        onPress={()=>bump(n=>n+1)} style={{minHeight:44,minWidth:44,alignItems:'center',justifyContent:'center'}}>
        <Icon name="RefreshCw" color={c.foreground} size={17}/>
      </Pressable>}
    </View> : changeScope}
    {!!result?.accounts.length && <Accounts {...props} agentId={agentId} accounts={result.accounts} now={now} key={revision} reload={()=>bump(n=>n+1)}/>}
  </View>;
}
type HostLimitProps = Pick<CardProps, 'host' | 'layout' | 'theme' | 'zh'>;

export function HostLimitsLink(props: HostLimitProps) {
  const [open, setOpen] = useState(false);
  return <>
    <Pressable accessibilityRole="button" onPress={()=>setOpen(true)}
      style={{...line,minHeight:44,gap:6,alignSelf:'flex-start'}}>
      <Icon name="Activity" color={props.theme.colors.foregroundMuted}/>
      <Text style={{fontSize:13,color:props.theme.colors.foreground}}>{props.zh?'本机额度':'Host limits'}</Text>
    </Pressable>
    {open && <HostLimits {...props} onClose={()=>setOpen(false)}/>}
  </>;
}

export function HostLimits({host, layout, theme, zh, onClose}: HostLimitProps & {onClose:()=>void}) {
  // Compact sheets can render outside the installation's context provider.
  const reader = useContext(QuotaContext);
  return <Modal open title={zh?'本机额度':'Host limits'} onOpenChange={open=>{if(!open)onClose();}}>
    <Modal.Content scrollable contentContainerStyle={{padding:12}}>
      <QuotaCard reader={reader} host={host} layout={layout} theme={theme} zh={zh}/>
      <Pressable accessibilityRole="button" onPress={onClose} style={{minHeight:44,justifyContent:'center',alignItems:'center'}}>
        <Text style={{color:theme.colors.foreground}}>{zh?'完成':'Done'}</Text>
      </Pressable>
    </Modal.Content>
  </Modal>;
}
