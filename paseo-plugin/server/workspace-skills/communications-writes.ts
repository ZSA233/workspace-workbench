import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { skillDraft, skillProgress, type ReviewInput, type SkillDraft, type SkillProgress } from '../../shared/skill-management.ts';
import { ArchiveServiceError, type CommunicationsConnection } from '../communications-connection.ts';
import { digest, readState, writeState } from '../session-state.ts';
import { bridgeText as text, bridgeObject as jsonObject, communicationsSkillPath } from './communications-contract.ts';

export const invocation = z.object({
  requestId: text, runId: z.string().max(512).nullish(), state: text, submissionState: z.string().max(512).optional(),
  result: z.unknown().optional(), error: z.unknown().optional(), execution: z.unknown().optional(), receipt: z.unknown().optional(),
  admitted: z.boolean().optional(), awaitingReview: z.boolean().optional(), restricted: z.boolean().optional(),
  isError: z.boolean().optional(), ok: z.boolean().optional(),
});
type Receipt = z.infer<typeof invocation>;
type PendingAction = {decision: ReviewInput['decision']; actionRequestId: string; itemVersion: number; sha256: string};
export type WriteRecord = SkillProgress & {
  fingerprint: string; binding: string; installationRevision: number; nativeSessionId: string;
  runId?: string; admitted?: boolean; action?: PendingAction; draft?: Pick<SkillDraft,'itemId'|'itemVersion'|'sha256'>;
};
type Context = {
  connection: CommunicationsConnection; current: () => void; consumerId: string; skillId: string;
  grant: {installationId: string; revision: number};
};

export function settlesWrite(receipt: Receipt) {
  if (receipt.awaitingReview || receipt.restricted) return false;
  if (receipt.submissionState === 'not_submitted' &&
      ['failed', 'rejected', 'blocked', 'not_submitted'].includes(receipt.state)) return true;
  if (receipt.state !== 'complete' || receipt.submissionState !== 'submitted' ||
      receipt.error || receipt.isError || receipt.ok === false) return false;
  const result = jsonObject.safeParse(receipt.result);
  if (!result.success) return receipt.result !== undefined;
  return result.data.ok !== false && !result.data.isError && !result.data.error &&
    !result.data.restricted && result.data.state !== 'restricted';
}
export const unknownWrite = (requestId: string): Receipt => ({ requestId, state: 'uncertain', submissionState: 'awaiting_receipt' });

export function readInvocation(data: unknown, requestId: string) {
  const result = invocation.parse(data);
  if (result.requestId !== requestId) throw Error('skill_invocation_mismatch');
  return result;
}

// A single atomic file per installation owns pending intents across native sessions.
// Keep only recent finished entries in the index. Old request IDs stay addressable.
export class SkillWrites {
  readonly key: string;
  constructor(consumerId: string, installationId: string) {
    this.key = 'communications-skill-writes:' + digest([consumerId,installationId]);
  }
  private rows() { return readState<WriteRecord[]>(this.key) ?? []; }
  recent() { return this.rows().map(row => skillProgress.parse(row)); }
  find(id: string) {
    return this.rows().find(row => row.requestId === id) ?? readState<WriteRecord>(this.key + ':' + digest(id));
  }
  pending(fingerprint: string) { return this.rows().find(row => !row.completed && row.fingerprint === fingerprint); }
  save(record: WriteRecord) {
    const latest = {...record, updatedAt: Date.now()};
    const keep = [latest];
    let count = latest.completed ? 1 : 0;
    for (const prior of this.rows()) {
      if (prior.requestId === latest.requestId) continue;
      if (prior.completed && ++count > 20) writeState(this.key + ':' + digest(prior.requestId),prior);
      else keep.push(prior);
    }
    writeState(this.key, keep);
    return latest;
  }
  record(record: WriteRecord, result: Receipt, draft?: SkillDraft) {
    const prior = this.find(record.requestId) ?? record;
    if (prior.fingerprint !== record.fingerprint || (prior.runId && result.runId && prior.runId !== result.runId)) {
      throw Error('skill_invocation_mismatch');
    }
    if (result.restricted) return this.save({...prior,restricted:true,draft:undefined});
    // Ignore a stale read that overlapped an explicit decision or a later result.
    if (prior.action?.actionRequestId !== record.action?.actionRequestId ||
        prior.updatedAt !== record.updatedAt || prior.completed) return prior;
    const itemState = draft?.state;
    const finished = itemState === 'delivered' || itemState === 'rejected';
    const edited = prior.action?.decision === 'edit' && draft && draft.itemVersion > prior.action.itemVersion &&
      draft.sha256 !== prior.action.sha256;
    const action = finished || edited || itemState === 'failed' ? undefined : prior.action;
    const error = typeof result.error === 'string' && /^[a-zA-Z0-9_.-]{1,160}$/.test(result.error) ? result.error : undefined;
    return this.save({...prior, runId: result.runId || prior.runId, state: result.state, error,
      submissionState:result.submissionState, admitted:result.admitted, restricted:false, itemState: itemState || prior.itemState,
      awaitingReview: !finished && (draft?.awaitingReview ?? result.awaitingReview ?? prior.awaitingReview),
      completed: finished || (!action && settlesWrite(result)), action, actionPending:action?.decision,
      draft: draft ? {itemId:draft.itemId, itemVersion:draft.itemVersion, sha256:draft.sha256} : prior.draft});
  }
}

function original(ctx: Context, record: WriteRecord, binding = record.binding) {
  if (record.id !== ctx.skillId) throw Error('skill_invocation_mismatch');
  return {
    path: communicationsSkillPath(record.id) + '/invocations/' + encodeURIComponent(record.requestId),
    fields: {consumerId:ctx.consumerId, nativeSessionId:record.nativeSessionId, version:record.version, binding},
  };
}

export async function lookupWrite(ctx: Context, record: WriteRecord, binding?: string): Promise<Receipt> {
  ctx.current();
  const {path,fields} = original(ctx,record,binding);
  try {
    const data = await ctx.connection.archive(path + '?' + new URLSearchParams(fields));
    ctx.current();
    const result = readInvocation(data,record.requestId);
    if (result.restricted) return {requestId:result.requestId,state:result.state,submissionState:result.submissionState,
      restricted:true, awaitingReview:result.awaitingReview};
    return result;
  } catch (error) {
    ctx.current();
    if (error instanceof ArchiveServiceError && error.code === 404 && error.message.includes('agent_skill_invocation_missing')) {
      if (record.admitted === false && record.completed && record.submissionState === 'not_submitted') {
        return {requestId:record.requestId, state:record.state, submissionState:record.submissionState, admitted:false,error:record.error};
      }
      return unknownWrite(record.requestId);
    }
    throw error;
  }
}

// Management RPC only. The model-facing skill bridge has no draft mutation action.
export async function manageWrite(ctx: Context, requestId: string, review?: ReviewInput) {
  const writes = new SkillWrites(ctx.consumerId,ctx.grant.installationId);
  let record = writes.find(requestId);
  if (!record) throw Error('skill_invocation_not_submitted');
  const {path,fields} = original(ctx,record);
  if (review) {
    const evidence = record.draft;
    if (!evidence || evidence.itemId !== review.itemId || evidence.itemVersion !== review.itemVersion ||
        evidence.sha256 !== review.sha256 || record.installationRevision !== ctx.grant.revision ||
        !record.awaitingReview || !['received','held','ready'].includes(record.itemState || '') ||
        record.action || record.completed || record.restricted) throw Error('skill_draft_changed');
    const actionRequestId = randomUUID();
    ctx.current();
    record = writes.save({...record,action:{decision:review.decision,actionRequestId,itemVersion:evidence.itemVersion,
      sha256:evidence.sha256},actionPending:review.decision});
    try {
      const data = await ctx.connection.archive(path + '/draft','POST',{...fields,...evidence,action:review.decision,actionRequestId,
        ...(review.decision === 'edit' ? {title:review.title,content:review.content} : {})});
      ctx.current();
      const result = readInvocation(data,requestId);
      record = writes.record(record,result);
    } catch (error) {
      ctx.current();
      // A lost POST stays reserved. Only a read of the original draft may settle it.
      if (error instanceof ArchiveServiceError && [400,403,404,409,422].includes(error.code)) {
        writes.save({...record, action:undefined, actionPending:undefined, draft:undefined});
        throw error;
      }
    }
  }
  const result = await lookupWrite(ctx,record);
  let draft: SkillDraft | undefined;
  if (!result.restricted && (result.awaitingReview || record.awaitingReview || record.action || record.draft)) {
    const data = await ctx.connection.archive(path + '/draft?' + new URLSearchParams(fields));
    ctx.current();
    draft = skillDraft.parse(data);
    if (draft.runId !== (result.runId || record.runId) ||
        (record.draft && (draft.itemId !== record.draft.itemId || draft.itemVersion < record.draft.itemVersion ||
          (draft.itemVersion === record.draft.itemVersion && draft.sha256 !== record.draft.sha256)))) {
      throw Error('skill_draft_mismatch');
    }
  }
  const latest = writes.record(record,result,draft);
  const visible = draft && !latest.restricted && latest.draft?.itemId === draft.itemId &&
    latest.draft.itemVersion === draft.itemVersion && latest.draft.sha256 === draft.sha256;
  return {progress:skillProgress.parse(latest),draft:visible ? draft : undefined};
}
