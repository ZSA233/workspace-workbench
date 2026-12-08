import { useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { copyText, useToast } from '../native-components';
import type { useIoActivity } from './use-io-activity';
import type { IoSettings } from '../../shared/io-activity';
import { cacheBytes } from '../cache-presentation';
import { Choice, Disclosure, Meter, Pair, RButton, ResourceDrawer, RText, Rule, type ResourceTheme } from './ui';
export function IoSettingsDrawer({ io, theme, mobile, onClose }: {
    io: ReturnType<typeof useIoActivity>;
    theme: ResourceTheme;
    mobile: boolean;
    onClose: () => void;
}) {
    const initial = io.data!.settings, [settings, setSettings] = useState<IoSettings>({ ...initial }), [saving, setSaving] = useState(false), [error, setError] = useState(''), [expanded, setExpanded] = useState(''), toast = useToast();
    const update = (next: Partial<IoSettings>) => setSettings(s => ({ ...s, ...next }));
    const toggle = (label: string, value: boolean, onValueChange: (value: boolean) => void) => <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, gap: 12 }}><RText theme={theme} size={17} bold>{label}</RText><Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{checked:value}} {...(Platform.OS==='web'?{'aria-checked':value}:{})} onPress={()=>onValueChange(!value)} style={{width:44,minHeight:44,justifyContent:'center'}}><View style={{height:24,width:44,borderRadius:12,backgroundColor:value?theme.colors.accent:theme.colors.border,justifyContent:'center'}}><View style={{height:20,width:20,borderRadius:10,backgroundColor:'#ffffff',marginLeft:value?22:2}}/></View></Pressable></View>;
    const save = async () => { if (saving)
        return; setSaving(true); setError(''); try {
        await io.save(settings);
        onClose();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setSaving(false);
    } };
    return <ResourceDrawer title="记录设置" theme={theme} mobile={mobile} onClose={() => { if (!saving)
        onClose(); }} footer={<><RButton theme={theme} label="取消" disabled={saving} onPress={onClose}/><RButton theme={theme} primary label={saving ? '正在保存…' : '保存设置'} disabled={saving} onPress={() => { void save(); }}/></>}>
  {toggle('轻量记录', settings.enabled, enabled => update({ enabled }))}
  <Pair label="保留时长" theme={theme} zIndex={10}><Choice label="保留时长" value={settings.retentionDays} options={[1, 3, 7, 14].map(value => ({ value, label: `${value} 天` }))} onChange={retentionDays => update({ retentionDays })} theme={theme}/></Pair>
  <Pair label="存储上限" theme={theme} zIndex={9}><Choice label="存储上限" value={settings.maxBytes} options={[4, 8, 16, 32].map(n => ({ value: n * 1024 * 1024, label: `${n} MiB` }))} onChange={maxBytes => update({ maxBytes })} theme={theme}/></Pair>
  <Pair label="记录占用" theme={theme}><RText theme={theme}>{cacheBytes(io.data!.storage.bytes)}</RText><View style={{ marginTop: 12 }}><Meter value={io.data!.storage.bytes} max={settings.maxBytes} theme={theme}/></View></Pair>
  <Rule theme={theme}/>{toggle('详细采样', settings.detailUntil > Date.now(), enabled => update({ detailUntil: enabled ? Date.now() + 600000 : 0 }))}<RText theme={theme} muted size={12}>手动开启 · 最长 10 分钟</RText><Rule theme={theme}/>
  <Disclosure title="记录范围" open={expanded === 'scope'} onPress={() => setExpanded(expanded === 'scope' ? '' : 'scope')} theme={theme}><RText theme={theme} muted size={12}>Workbench 发起的文件 API、Git / 其他子进程、HTTP 请求和连接尝试。次数不代表物理磁盘 IOPS，也不包含宿主或子进程内部的读写。</RText><RText theme={theme} muted size={12}>命令只保存签名；不记录文件内容、聊天正文、请求地址或凭据。</RText></Disclosure>
  <Disclosure title="存储与导出" open={expanded === 'storage'} onPress={() => setExpanded(expanded === 'storage' ? '' : 'storage')} theme={theme}><Pair label="批量写入" theme={theme}>{`${io.data!.storage.flushes} 次`}</Pair><Pair label="事务准备耗时" theme={theme}>{`${Math.round(io.data!.storage.writeMs)} ms`}</Pair><Pair label="丢弃记录" theme={theme}>{io.data!.storage.dropped}</Pair><Pair label="省略样例" theme={theme}>{io.data!.storage.sampledOut}</Pair><Pair label="记录起点" theme={theme}>{io.data!.coverage.length ? new Date(io.data!.coverage[0].from).toLocaleString() : '—'}</Pair>{io.data!.storage.error ? <RText theme={theme} muted>{io.data!.storage.error}</RText> : null}<RButton theme={theme} label="复制导出记录" onPress={() => { void io.exportRecords().then(result => copyText(result.text)).then(() => toast.show('已复制导出记录')).catch(() => setError('导出失败')); }}/></Disclosure>
  {error ? <RText theme={theme} muted>{error}</RText> : null}
 </ResourceDrawer>;
}
