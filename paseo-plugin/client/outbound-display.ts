import type { OutboundDelivery } from '../shared/outbound.ts';

export const outboundState=(state:string,zh=true)=>({
 preparing:zh?'准备文件':'Preparing files',ready:zh?'待发送':'Ready',sending:zh?'提交待核对':'Submission pending',
 submitted:zh?'已提交':'Submitted',queued:zh?'排队发送':'Queued',dispatching:zh?'发送中':'Sending',
 pending:zh?'等待平台回执':'Waiting for receipt',waiting:zh?'等待平台回执':'Waiting for receipt',
 running:zh?'发送中':'Sending',
 accepted:zh?'平台已接收':'Accepted by platform',complete:zh?'平台已接收全部文件':'All files accepted',
 failed:zh?'发送失败':'Failed',uncertain:zh?'结果待核对':'Receipt unknown',cancelled:zh?'已取消':'Cancelled',
}[state]||state);
export function pollOutbound(delivery?:OutboundDelivery){
 if(!delivery)return false;
 return delivery.files.some(f=>['queued','preparing','dispatching','pending'].includes(f.state))?2000:false;
}
export function outboundExecutionLabel(delivery:OutboundDelivery|undefined,state:string,zh=true){
 if(delivery?.execution.waitReason==='configuration')return zh?'等待钉钉账号就绪':'Waiting for DingTalk configuration';
 if(delivery?.execution.waitReason==='retry')return zh?'等待服务恢复':'Waiting for service recovery';
 return outboundState(delivery?.execution.state||state,zh);
}
export function outboundError(message:string,zh=true){
 const errors:Record<string,[string,string]>={
  outbound_person_unresolved:['缺少人员编号，请重选收件人。','Missing person ID. Select the recipient again.'],
  outbound_target_missing:['收件人已失效，请重新选择。','This recipient is unavailable. Select again.'],
  invalid_outbound_target:['无法确认收件人，请重新选择。','Select a verified recipient.'],
  outbound_not_authorized:['当前钉钉身份没有发送权限，请检查账号和应用授权。','Check the DingTalk account and application permissions.'],
  outbound_executor_not_ready:['正在等待钉钉账号就绪。','Waiting for the DingTalk account to become ready.'],
  outbound_source_disabled:['钉钉来源未启用，请先检查连接设置。','Enable and check the DingTalk source first.'],
  outbound_preview_expired:['发送预览已过期，请重新选择收件人并准备。','The preview expired; select the recipient and prepare again.'],
  outbound_directory_conflict:['会话列表已更新或过期，请刷新后重新选择。','Refresh the conversation list and select the recipient again.'],
  outbound_file_expired:['暂存文件已过期，请从文件列表重新准备。','The uploaded file expired; prepare it from the file list again.'],
  outbound_file_limit:['每个文件最多 20 MiB，一次最多 20 个文件。','Select up to 20 files, at most 20 MiB each.'],
  outbound_sender_unavailable:['当前身份无法向此对象发送文件。','The current identity cannot send files to this recipient.'],
  outbound_retry_conflict:['原发送状态已变化，请刷新结果后再操作。','The original delivery changed; refresh its result.'],
  project_connection_changed:['连接配置已变化，请重新打开发送窗口。','The connection changed; reopen the send dialog.'],
  outbound_preparation_missing:['此连接下没有原发送记录，请重新选择或打开发送记录。','Open send history or select files again for this connection.'],
  file_source_changed:['选中的文件已修改，请重新选择。','The selected file changed; select its new version.'],
 };
 for(const [code,text] of Object.entries(errors))if(message.includes(code))return text[zh?0:1];
 if(message.includes('route_missing')||message.includes('http_404'))return zh?'当前档案服务尚未提供文件发送接口，请更新服务。':'Update the archive service to use file delivery.';
 return message;
}
