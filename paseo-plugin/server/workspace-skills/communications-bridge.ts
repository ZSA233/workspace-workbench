import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PaseoApi } from '@getpaseo/client';
import type { SkillCall } from '../../shared/workspace-skills.ts';
import type { WorkbenchExtensions } from '../extensions.ts';
import { lookupWrite, readInvocation, SkillWrites, unknownWrite, type WriteRecord } from './communications-writes.ts';
export { invocation, settlesWrite } from './communications-writes.ts';
import { ArchiveServiceError } from '../communications-connection.ts';
import { digest, readState, writeState } from '../session-state.ts';
import { bridgeText as text, bridgeObject as jsonObject, bridgeProjection as projection, communicationsSkillPath } from './communications-contract.ts';
import { withCommunicationsSkill } from './communications.ts';

const resolvedSkill = projection.extend({
  binding: z.string().min(1).max(8192), consumerId: text, nativeSessionId: text, skillId: text, version: text,
  installationId: text, installationRevision: z.number().int().positive(), expiresAt: z.number().int().positive(),
});
const requestIdField = text.refine(value => value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f]/u.test(value));
export const invokeInput = z.object({ toolId: text, arguments: jsonObject, requestId: requestIdField });
export const receiptInput = z.object({ requestId: requestIdField });
type ResolvedSkill = z.infer<typeof resolvedSkill>;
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
    const writes = new SkillWrites(consumerId,grant.installationId);
    const fingerprint = request && digest([request.toolId, request.arguments]);
    // Lazily adopt a pre-upgrade entry from its authenticated original session.
    const legacyOwner = digest([consumerId,sessionId,grant.installationId]);
    const find = (id: string) => {
      const row = writes.find(id);
      if (row) return row;
      const legacy = readState<Pick<WriteRecord,'fingerprint'|'binding'|'version'|'installationRevision'|'completed'>>(
        'communications-skill-invocation:' + digest([legacyOwner,id]));
      if (!legacy) return;
      return writes.save({...legacy, requestId:id, id:skillId, toolId:request?.toolId || 'legacy',
        state:legacy.completed ? 'complete' : 'uncertain', updatedAt:Date.now(), nativeSessionId:sessionId});
    };
    const originalReceipt = () => find(requestId);
    const pendingIntent = () => {
      if (!fingerprint) return;
      const legacy = readState<{requestId:string}>('communications-skill-intent:' + digest([legacyOwner,fingerprint]));
      if (legacy) find(legacy.requestId);
      const pending = writes.pending(fingerprint);
      if (pending) return { ok:false, error:{code:'skill_write_pending',requestId:pending.requestId} };
    };
    const receipt = async (record: WriteRecord) => {
      const fresh = readState<ResolvedSkill>(bindingKey);
      const binding = record.nativeSessionId === sessionId && fresh && fresh.expiresAt > Date.now() &&
        fresh.version === record.version && fresh.installationRevision === record.installationRevision ? fresh.binding : record.binding;
      const result = await lookupWrite(authority,record,binding);
      writes.record(record,result);
      return {ok:true,result};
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
    const record = selected.readOnly ? undefined : writes.save({
      requestId, id:skillId, toolId:request.toolId, nativeSessionId:sessionId, updatedAt:Date.now(),
      state:'dispatching', submissionState:'unknown', fingerprint:fingerprint!, binding:resolved.binding,
      version, installationRevision:grant.revision, completed:false,
    });
    try {
      const data = await connection.archive(path + '/invoke', 'POST', {
        ...scope, ...request, binding:resolved.binding, ...(record ? {intentId:requestId} : {}),
      });
      current();
      const result = readInvocation(data,requestId);
      if (record) writes.record(record,result);
      return {ok:true,result};
    } catch (error) {
      current();
      if (selected.readOnly) throw error;
      if (record) writes.record(record,unknownWrite(requestId));
      if (error instanceof ArchiveServiceError) throw error;
      return { ok: true, result: unknownWrite(requestId) };
    }
  });
}
