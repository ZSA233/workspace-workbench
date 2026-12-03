import type {ArchiveMessage} from '../../shared/extensions/project-communications/topics.ts';

export function forwardedMessage(base:ArchiveMessage):ArchiveMessage{
  const ref=(index:number)=>({resourceId:'resource-'+index,type:'image',download:{arguments:{'message-id':'child-'+index,'open-conversation-id':'forward-group'}}});
  const image=(index:number)=>({id:'forward-image-'+index,name:'图片.png',mimeType:'image/png',kind:'image',state:'ready',
    resourceId:'resource-'+index,resourceType:'image',resourceRole:'forwarded',resourceMessageId:'child-'+index,resourceConversationId:'forward-group'});
  return {...base,id:'forwarded-message',version:'forwarded-v1',displayText:undefined,externalMessageId:'native-forward',
    sender:'转发者',senderId:'forwarder',text:'吴亦彤的聊天记录\n吴亦彤:用户权限管理\n吴亦彤:[消息]\n王远:[消息]',
    assets:[image(1),image(2)],raw:{forwarded:[
      {messageId:'child-0',conversationId:'forward-group',sender:'吴亦彤',senderId:'author-wu',createTime:'2026-12-03T10:12:00Z',text:'用户权限管理，需要进一步细分勾选。'},
      {messageId:'child-1',conversationId:'forward-group',sender:'吴亦彤',senderId:'author-wu',createTime:'2026-12-03T10:13:00Z',
        text:'[图片消息](mediaId=resource-1)\nVIP 等级逐级拆分。',resourceRefs:[ref(1)]},
      {messageId:'child-2',conversationId:'forward-group',sender:'王远',senderId:'author-wang',createTime:'2026-12-03T10:14:00Z',
        text:'[图片消息](mediaId=resource-2)\nBD 层级和客户端权限分别配置。',resourceRefs:[ref(2)]},
    ]}};
}
export function quotedMessage(base:ArchiveMessage):ArchiveMessage{
  return {...base,id:'reply-message',version:'reply-v1',displayText:undefined,sender:'王远',senderId:'author-wang',text:'@吴亦彤 收到，按这张图处理。',replyTo:'native-quote',assets:[],
    replyPreview:{state:'ready',captured:true,messageId:'quoted-message',archiveId:'quote-archive',version:'quote-v1',sourceId:base.sourceId,
      sourceAccountId:base.sourceAccountId,channelId:base.channelId,sender:'吴亦彤',day:'2026-12-03',time:'18:12:00',
      textPreview:'请按 VIP 等级分别配置。',textTruncated:false,asset:{id:'quote-image',messageId:'quoted-message',archiveId:'quote-archive',name:'引用截图.png',kind:'image',mimeType:'image/png',state:'ready'}}};
}
