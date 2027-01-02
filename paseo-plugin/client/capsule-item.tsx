import type { ComponentType } from 'react';
import type { PluginClientContext, PluginButtonContentProps } from '@getpaseo/plugin/client';
import type { QuotaReader } from './resources/quota-reader';

// Paseo collects items synchronously. Resolve the optional UI export only
// inside the capability branch and load the full card only on open.
type OpenWorkbench = (workspaceId: string, agentId?: string) => void;
type PillTarget = Omit<PluginButtonContentProps, 'context' | 'close'> & {agentId:string};
type Popover = PillTarget & {close():void};
type PillItem = PillTarget & {openPopover(content:ComponentType<Popover>):void};
type Official = {addComposerPillItem?(item:{id:string;title:string;Component:ComponentType<PillItem>}):()=>void};

export function registerOfficialPill(client: PluginClientContext, open: OpenWorkbench, reader: QuotaReader) {
  const api = client as unknown as Official;
  if (typeof api.addComposerPillItem !== 'function') return;
  try {
    const { ComposerPill } = require('@getpaseo/plugin/client/ui') as unknown as {
      ComposerPill?: ComponentType<{icon:string;label:string;title:string;onPress():void}>;
    };
    if (!ComposerPill) return;
    const Item = (props: PillItem) => {
      if (!props.agentId || !props.workspaceId || !props.host.id) return null;
      const key = JSON.stringify([props.host.id, props.workspaceId, props.agentId]);
      const show = () => props.openPopover(function Content(current) {
        if (JSON.stringify([current.host.id, current.workspaceId, current.agentId]) !== key) return null;
        const { WorkspaceOverview } = require('./workbench-capsule') as typeof import('./workbench-capsule');
        return <WorkspaceOverview key={key} {...current} context="agent" reader={reader} openWorkbench={open}/>;
      });
      return <ComposerPill icon="Layers" label="Workbench" title="Workbench" onPress={show}/>;
    }
    return api.addComposerPillItem({id:'workbench-overview',title:'Workbench',Component:Item});
  } catch { return; } // Older shells may expose only the legacy contribution.
}
