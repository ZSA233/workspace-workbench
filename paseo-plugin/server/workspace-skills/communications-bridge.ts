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
const invocation = z.object({
  requestId: text, runId: z.string().max(512).optional(), state: text, submissionState: z.string().max(512).optional(),
  result: z.unknown().optional(), error: z.unknown().optional(), execution: z.unknown(), receipt: z.unknown().optional(),
});
const requestIdField = text.refine(value => value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f]/u.test(value));
const invokeInput = z.object({ toolId: text, arguments: jsonObject, requestId: requestIdField }).strict();
const receiptInput = z.object({ requestId: requestIdField }).strict();
type ResolvedSkill = z.infer<typeof resolvedSkill>;
type WriteRecord = { fingerprint: string; binding: string };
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
    const journalKey = 'communications-skill-invocation:' + digest([owner, requestId]);
    const readResult = (data: unknown) => {
      const result = invocation.parse(data);
      if (result.requestId !== requestId) throw Error('skill_invocation_mismatch');
      return result;
    };
    const receipt = async (record: WriteRecord) => {
      current();
      try {
        const query = new URLSearchParams({ ...scope, binding: record.binding });
        const data = await connection.archive(path + '/invocations/' + encodeURIComponent(requestId) + '?' + query);
        current();
        return { ok: true, result: readResult(data) };
      } catch (error) {
        current();
        if (error instanceof ArchiveServiceError && error.code === 404 && error.message.includes('agent_skill_invocation_missing')) {
          return { ok: true, result: unknownWrite(requestId) };
        }
        throw error;
      }
    };
    const prior = readState<WriteRecord>(journalKey);
    if (prior) {
      if (request && prior.fingerprint !== digest(request)) throw Error('skill_request_id_conflict');
      return receipt(prior);
    }
    if (!request) throw Error('skill_invocation_not_submitted');
    const resolved = readState<ResolvedSkill>(bindingKey);
    if (!resolved || resolved.expiresAt <= Date.now()) throw Error('skill_resolve_required');
    const selected = resolved.tools.find(item => item.id === request.toolId);
    if (!selected) throw Error('skill_tool_not_resolved');

    if (!selected.readOnly) await beforeWrite();
    current();
    // Another call can enter while awaiting the host's execution-mode check.
    // Consult the journal again, synchronously, before registering a write.
    const concurrent = readState<WriteRecord>(journalKey);
    if (concurrent) {
      if (concurrent.fingerprint !== digest(request)) throw Error('skill_request_id_conflict');
      return receipt(concurrent);
    }
    if (!selected.readOnly) writeState(journalKey, { fingerprint: digest(request), binding: resolved.binding } satisfies WriteRecord);
    try {
      const data = await connection.archive(path + '/invoke', 'POST', { ...scope, ...request, binding: resolved.binding });
      current();
      return { ok: true, result: readResult(data) };
    } catch (error) {
      current();
      if (selected.readOnly || error instanceof ArchiveServiceError) throw error;
      return { ok: true, result: unknownWrite(requestId) };
    }
  });
}
