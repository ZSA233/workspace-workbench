const messages:Record<string,string>={
 organizer_background_refresh_paused:'后台自动刷新已暂停，请使用手动操作',
 organizer_model_backoff:'本次生成失败，稍后重试',organizer_model_cooling:'模型连接冷却中',organizer_model_retry_paused:'连续失败，已暂停自动重试',
 organizer_model_probe_invalid:'模型返回了意外的测试结果',organizer_model_probe_timeout:'模型连接检测超时',
 organizer_title_write_uncertain:'上次标题写入结果待核对，请先预览确认',
 organizer_context_allocation_invalid:'上下文上限不足以容纳输出预留和提示词，请检查模型高级设置',
 organizer_associations_changed:'关联或工作区已变化，请重新读取后选择',organizer_association_workspace_unavailable:'所选工作区已不可用，请重新读取',organizer_host_workspace_unavailable:'当前会话不可用，请切回会话重试',
 organizer_session_no_commits:'尚无独立提交材料，暂不生成标题',organizer_session_context_too_large:'关联材料超出当前模型预算，请调整上下文预算',organizer_model_workspace_invalid:'模型摘要结果不完整，请重试',organizer_model_conversation_missing:'模型未返回会话增量摘要',organizer_model_brief_too_long:'模型摘要过长，请重试',organizer_model_title_invalid:'模型标题格式不符合要求',
 organizer_model_required:'请选择模型连接',organizer_source_changed:'资料已更新，请刷新预览',organizer_preview_changed:'预览已过期，请刷新预览',organizer_settings_changed:'命名设置已更新，请刷新预览',organizer_title_write_busy:'标题正在应用，请稍候',organizer_external_title_change:'标题已被修改，需人工核对',settings_revision_conflict:'设置已更新，请重新保存',organizer_model_evidence_invalid:'模型来源引用未通过校验',organizer_sushi_model_not_loaded:'指定模型未就绪',organizer_model_output_incomplete:'模型输出不完整',organizer_context_budget_too_small:'输入预算不足',organizer_queue_full:'任务队列已满',organizer_model_queue_full:'模型队列已满',organizer_job_missing:'任务记录已不存在',organizer_legacy_job_reselect:'请重新选择处理范围',organizer_restore_unavailable:'当前标题无法恢复，请核对维护记录',
};
export function organizerErrorLabel(value:string,fallback?:string){const code=Object.keys(messages).find(code=>value===code);if(code)return messages[code];if(value.startsWith('organizer_model_http_'))return '模型接口返回 HTTP '+value.slice('organizer_model_http_'.length);if(Object.values(messages).includes(value)||/^模型接口返回 HTTP \d+$/.test(value))return value;return fallback??value;}
