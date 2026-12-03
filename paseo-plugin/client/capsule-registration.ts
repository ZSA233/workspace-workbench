import type { PluginButtonContentProps, PluginClientContext } from '@getpaseo/plugin/client';
import type { ComponentType } from 'react';
import type { ConversationContext } from './composer-context.ts';

/** Replace one contribution on focus changes. Collapsed pills perform no RPC. */
export function createCapsuleRegistration(client: Pick<PluginClientContext, 'addComposerPill'>,
  content: (context: ConversationContext) => ComponentType<PluginButtonContentProps>) {
  let registration: ReturnType<PluginClientContext['addComposerPill']> | undefined;
  let key = '', closed = false;
  return {
    select(context: ConversationContext | undefined) {
      if (closed) return;
      const next = context ? JSON.stringify([context.serverId, context.workspaceId, context.agentId]) : '';
      if (key === next) return;
      registration?.remove(); registration = undefined; key = '';
      if (!context) return;
      registration = client.addComposerPill({ id: 'workbench-overview', workspaceId: context.workspaceId, agentId: context.agentId,
        button: { title: 'Workbench', label: 'Workbench', icon: 'Layers', behavior: { kind: 'popover', Content: content(context) } } });
      key = next;
    },
    close() { closed = true; registration?.remove(); registration = undefined; key = ''; },
  };
}
