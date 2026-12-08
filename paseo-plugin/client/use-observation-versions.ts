import type { IoTrigger } from "../shared/io-activity";
import { observationQueries } from './observation-query-cache.ts';
import { OBSERVATION_POLICY } from '../shared/observation-policy.ts';
import { useEffect, useRef, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { observerQuery, type ObserverResponse } from '../shared/observer';
import { createObservationCoordinator, type QueryView } from './observation-coordinator.ts';
import {useRefreshOnForeground} from './foreground-refresh';


const controllers = new WeakMap<QueryClient, Map<string, Controller>>();
type Subscriber = { ids: string[]; refs: boolean; reader: (ids: string[],force:boolean,refs:boolean,trigger?:IoTrigger) => Promise<ObserverResponse>; issue(value: string | null): void; pending(value:boolean):void };
function createController(project: string, client: QueryClient, remove: () => void) {
  const subscribers = new Set<Subscriber>();
  let disposal: ReturnType<typeof setTimeout> | undefined;
  const coordinator = createObservationCoordinator(project, {
    queries: () => observationQueries(client, project),
    read: (ids,force=false,trigger) => subscribers.values().next().value!.reader(ids,force,[...subscribers].some(s=>s.refs),trigger),
    pending: value => { for (const subscriber of subscribers) subscriber.pending(value); },
    issue: value => { for (const subscriber of subscribers) subscriber.issue(value); },
  });
  const unsubscribeCache = client.getQueryCache().subscribe(event => {const key=event.query.queryKey;if(key[0]==='workspace-workbench'&&(key[1]===project||key[1]==='file-review'&&key[2]===project))coordinator.changed();});
  function add(subscriber: Subscriber) {
    clearTimeout(disposal); disposal = undefined;
    const upgradeRefs=subscriber.refs&&subscribers.size>0&&![...subscribers].some(s=>s.refs);
    subscribers.add(subscriber);
    const unsubscribe = coordinator.subscribe(subscriber.ids);
    if(upgradeRefs)void coordinator.demand();
    return () => {
      unsubscribe(); subscribers.delete(subscriber);
      queueMicrotask(() => {
        if (!subscribers.size && !disposal) disposal = setTimeout(() => {
          disposal = undefined;
          if (subscribers.size) return;
          unsubscribeCache(); coordinator.close(); remove();
        }, OBSERVATION_POLICY.retentionMs);
      });
    };
  }
  return {coordinator, add};
}
type Controller = ReturnType<typeof createController>;

export function refreshObservations(client: QueryClient, project: string, matches?: (q: QueryView) => boolean) {
  return controllers.get(client)?.get(project)?.coordinator.refresh(matches) || Promise.resolve();
}
export function demandObservations(client: QueryClient, project: string) {
  return controllers.get(client)?.get(project)?.coordinator.demand() || Promise.resolve();
}
export function observationRefreshDiagnostics(client: QueryClient, project: string) {
  const counters = controllers.get(client)?.get(project)?.coordinator.counters;
  return counters ? { ...counters, reasons: { ...counters.reasons }, state: controllers.get(client)?.get(project)?.coordinator.debug() } : null;
}
export function useObservationDemand(projectConfig: string | undefined, workspaceIds: string[], enabled = true, refs = true) {
  const [issue, setIssue] = useState<string | null>(null),[pending,setPending]=useState(false);
  const rpc = useRpc(observerQuery), client = useQueryClient();
  const noteRevision=useRef<string|undefined>(undefined);
  const rpcRef = useRef(rpc); rpcRef.current = rpc;
  const idsKey = JSON.stringify([...new Set(workspaceIds.filter(Boolean))].sort());
  useRefreshOnForeground(enabled&&!!projectConfig,()=>{if(projectConfig)controllers.get(client)?.get(projectConfig)?.coordinator.focus();});
  useEffect(() => {
    if (!enabled || !projectConfig) { setIssue(null);setPending(false); return; }
    let projects = controllers.get(client);
    if (!projects) { projects = new Map(); controllers.set(client, projects); }
    let controller = projects.get(projectConfig);
    if (!controller) {
      controller = createController(projectConfig, client, () => { if (projects!.get(projectConfig) === controller) projects!.delete(projectConfig); });
      projects.set(projectConfig, controller);
    }
    const remove = controller.add({ ids: JSON.parse(idsKey), refs, issue: setIssue, pending:setPending,
      reader: async (ids,force,refs,trigger) => {const response=await rpcRef.current({ projectConfig, io:{source:refs?'git':'files',trigger:trigger||'selection'},method: 'observer.versions', params: { workspaceIds: ids,demand:true,demandRefs:refs,forceDemand:force } });const revision=(response.result as {notesRevision?:string}|undefined)?.notesRevision;if(revision&&noteRevision.current!==revision){noteRevision.current=revision;void client.invalidateQueries({queryKey:['change-notes',projectConfig]});}return response;} });
    return () => { remove(); setIssue(null);setPending(false); };
  }, [projectConfig, idsKey, enabled, client,refs]);
  return {issue,pending};
}

export function useObservationVersions(projectConfig: string | undefined, workspaceIds: string[], enabled = true,refs=true) {return useObservationDemand(projectConfig,workspaceIds,enabled,refs).issue;}
