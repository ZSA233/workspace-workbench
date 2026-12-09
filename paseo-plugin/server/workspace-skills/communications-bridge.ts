import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PaseoApi } from '@getpaseo/client';
import type { SkillCall } from '../../shared/workspace-skills.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { ArchiveServiceError } from '../communications-connection.ts';
import { digest, readState, writeState } from '../session-state.ts';
import { bridgeText as text, bridgeObject as jsonObject, bridgeProjection as projection, communicationsSkillPath } from './communications-contract.ts';
import { withCommunicationsSkill } from './communications.ts';

const resolvedSkill = projection.extend({
  binding: z.string().min(1).max(8192), consumerId: text, nativeSessionId: text, skillId: text, version: text,
  installationId: text, installationRevision: z.number().int().positive(), expiresAt: z.number().int().positive(),
});
export const invocation = z.object({
  requestId: text, runId: z.string().max(512).nullish(), state: text, submissionState: z.string().max(512).optional(),
  result: z.unknown().optional(), error: z.unknown().optional(), execution: z.unknown().optional(), receipt: z.unknown().optional(),
  awaitingReview: z.boolean().optional(), restricted: z.boolean().optional(), isError: z.boolean().optional(), ok: z.boolean().optional(),
});
const requestIdField = text.refine(value => value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f]/u.test(value));
export const invokeInput = z.object({ toolId: text, arguments: jsonObject, requestId: requestIdField });
export const receiptInput = z.object({ requestId: requestIdField });
type ResolvedSkill = z.infer<typeof resolvedSkill>;
type WriteRecord = {
  fingerprint: string; binding: string; version: string; installationRevision: number; completed: boolean;
};
export function settlesWrite(receipt: z.infer<typeof invocation>) {
  if (receipt.awaitingReview) return false;
  if (receipt.submissionState === 'not_submitted' &&
      ['failed', 'rejected', 'blocked', 'not_submitted'].includes(receipt.state)) return true;
  if (receipt.state !== 'complete' || receipt.submissionState !== 'submitted' ||
      receipt.error || receipt.restricted || receipt.isError || receipt.ok === false) return false;
  const result = jsonObject.safeParse(receipt.result);
  if (!result.success) return receipt.result !== undefined;
  return result.data.ok !== false && !result.data.isError && !result.data.error &&
    !result.data.restricted && result.data.state !== 'restricted';
}
const unknownWrite = (requestId: string) => ({ requestId, state: 'uncertain', submissionState: 'awaiting_receipt' });

export function callCommunicationsSkill(input: SkillCall, api: PaseoApi, extensions: WorkbenchExtensions) {
  return withCommunicationsSkill(input, api, extensions, async authority => {
    const { connection, current, beforeWrite, consumerId, sessionId, skillId, version, owner, grant } = authority;
    const path = communicationsSkillPath(skillId);
    const scope = { consumerId, nativeSessionId: sessionId, version };
    const bindingKey = 'communications-skill-resolution:' + owner;
    if (input.action === 'central.resolve') {
      current();
      const result = resolvedSkill.parse(await connection.archive(path + '/resolve', 'POST', { ...scope, requestId: randomUUID() }));
      current();
      if (result.consumerId !== consumerId || result.nativeSessionId !== sessionId || result.skillId !== skillId ||
          result.version !== version || result.installationId !== grant.installationId || result.installationRevision !== grant.revision ||
          result.expiresAt <= Date.now() || new Set(result.tools.map(item => item.id)).size !== result.tools.length) {
        throw Error('skill_resolution_mismatch');
      }
      writeState(bindingKey, result);
      return { ok: true, result: { skillId, version, tools: result.tools, resources: result.resources, expiresAt: result.expiresAt } };
    }

    if (input.action !== 'central.invoke' && input.action !== 'central.receipt') throw Error('skill_action_unavailable');
    const request = input.action === 'central.invoke' ? invokeInput.parse(input.input) : undefined;
    const { requestId } = request ?? receiptInput.parse(input.input);
    const journalOwner = digest([consumerId, sessionId, grant.installationId]);
    const journalKey = (id: string) => 'communications-skill-invocation:' + digest([journalOwner, id]);
    const fingerprint = request && digest([request.toolId, request.arguments]);
    const intentKey = 'communications-skill-intent:' + digest([journalOwner, fingerprint]);
    const originalReceipt = () => readState<WriteRecord>(journalKey(requestId));
    const pendingIntent = () => {
      const original = readState<{ requestId: string }>(intentKey)?.requestId;
      if (!original || original === requestId || readState<WriteRecord>(journalKey(original))?.completed) return;
      return { ok: false, error: { code: 'skill_write_pending', requestId: original } };
    };
    const recordOutcome = (record: WriteRecord, result: z.infer<typeof invocation>) => {
      if (!record.completed && settlesWrite(result)) writeState(journalKey(requestId), { ...record, completed: true });
      return { ok: true, result };
    };
    const readResult = (data: unknown) => {
      const result = invocation.parse(data);
      if (result.requestId !== requestId) throw Error('skill_invocation_mismatch');
      return result;
    };
    const receipt = async (record: WriteRecord) => {
      current();
      try {
        const fresh = readState<ResolvedSkill>(bindingKey);
        const binding = fresh && fresh.expiresAt > Date.now() && fresh.version === record.version &&
          fresh.installationRevision === record.installationRevision ? fresh.binding : record.binding;
        const query = new URLSearchParams({ ...scope, version: record.version, binding });
        const data = await connection.archive(path + '/invocations/' + encodeURIComponent(requestId) + '?' + query);
        current();
        return recordOutcome(record, readResult(data));
      } catch (error) {
        current();
        if (error instanceof ArchiveServiceError && error.code === 404 && error.message.includes('agent_skill_invocation_missing')) {
          return { ok: true, result: unknownWrite(requestId) };
        }
        throw error;
      }
    };
    const prior = originalReceipt();
    if (prior) {
      if (request && prior.fingerprint !== fingerprint) throw Error('skill_request_id_conflict');
      return receipt(prior);
    }
    if (!request) throw Error('skill_invocation_not_submitted');
    const blocked = pendingIntent();
    if (blocked) return blocked;
    const resolved = readState<ResolvedSkill>(bindingKey);
    if (!resolved || resolved.expiresAt <= Date.now()) throw Error('skill_resolve_required');
    const selected = resolved.tools.find(item => item.id === request.toolId);
    if (!selected) throw Error('skill_tool_not_resolved');

    if (!selected.readOnly) await beforeWrite();
    current();
    // Another call can enter while awaiting the host's execution-mode check.
    // Consult the journal again, synchronously, before registering a write.
    const concurrent = originalReceipt();
    if (concurrent) {
      if (concurrent.fingerprint !== fingerprint) throw Error('skill_request_id_conflict');
      return receipt(concurrent);
    }
    const stillBlocked = pendingIntent();
    if (stillBlocked) return stillBlocked;
    const record: WriteRecord | undefined = selected.readOnly ? undefined : {
      fingerprint: fingerprint!, binding: resolved.binding, version, installationRevision: grant.revision, completed: false,
    };
    if (record) {
      writeState(journalKey(requestId), record);
      writeState(intentKey, { requestId });
    }
    try {
      const data = await connection.archive(path + '/invoke', 'POST', { ...scope, ...request, binding: resolved.binding });
      current();
      const result = readResult(data);
      return record ? recordOutcome(record, result) : { ok: true, result };
    } catch (error) {
      current();
      if (selected.readOnly || error instanceof ArchiveServiceError) throw error;
      return { ok: true, result: unknownWrite(requestId) };
    }
  });
}
