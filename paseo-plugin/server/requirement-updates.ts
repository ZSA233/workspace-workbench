import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from './io/fs.ts';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  maxStatusBatch,
  requirementKey,
  pendingRequirementWrite,
  type RequirementRef,
  type RequirementSources,
  type RequirementUpdate,
} from '../shared/extensions/project-communications/requirements.ts';
import { checkRows, type ArchiveRequirements } from './archive-requirements.ts';
import { requirementHash as hash } from './requirement-copies.ts';
import { ArchiveServiceError } from './communications-connection.ts';
type Receipt = {
  id: string;
  bindingId: string;
  libraryId: string;
  state: string;
  error?: string;
  operation?: string;
  recordId?: string;
  requestId?: string;
  submissionState?: string;
};

// Only the documented pre-dispatch responses release the intent. A 409
// alone can mean an existing, potentially successful operation.
export function rejectedStatusWrite(error: unknown, issue = false) {
  if (!(error instanceof ArchiveServiceError)) return false;
  const { code, message } = error;
  if (issue)
    return (
      (code === 400 && ['invalid_issue_transition', 'invalid_issue_required_fields'].includes(message)) ||
      (code === 403 && message === 'issue_write_not_authorized') ||
      (code === 409 && message === 'issue_version_conflict')
    );
  return (
    (code === 400 && /^invalid_(requirement|capability)_[a-z_]+$/.test(message)) ||
    (code === 403 && message === 'capability_account_revoked') ||
    (code === 409 && message === 'capability_revision_conflict') ||
    ([400, 401, 403, 404].includes(code) &&
      /^(capability_(mapping_unavailable|binding_missing|binding_disabled)|unauthorized|forbidden)$/.test(message))
  );
}
const activeUpdates = new Set<string>();
/** Intent before dispatch. Recovery reads the original operation, never PUTs again. */
export class RequirementUpdates {
  readonly archive: ArchiveRequirements;
  readonly current: () => void;
  constructor(archive: ArchiveRequirements, current: () => void = () => {}) {
    this.archive = archive;
    this.current = current;
  }
  private path(id: string) {
    return join(this.archive.root, 'extensions', 'requirement-updates', hash(this.archive.scope), hash(id) + '.json');
  }
  private write(value: RequirementUpdate, once = false) {
    const file = this.path(value.requestId);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (once) {
      writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      return;
    }
    const temp = file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    renameSync(temp, file);
  }
  private read(id: string): RequirementUpdate {
    return JSON.parse(readFileSync(this.path(id), 'utf8'));
  }
  private result(value: RequirementUpdate) {
    value.state = value.items.every((item) => item.state === 'verified')
      ? 'verified'
      : value.items.some((item) => ['pending', 'uncertain'].includes(item.state))
        ? 'uncertain'
        : 'failed';
    this.write(value);
    return value;
  }
  private checkReceipt(item: RequirementUpdate['items'][number], receipt: Receipt) {
    if (
      receipt.id !== item.operationId ||
      receipt.bindingId !== item.ref.bindingId ||
      (receipt.recordId && receipt.recordId !== item.ref.recordId) ||
      (receipt.operation && receipt.operation !== 'requirements.update') ||
      (receipt.requestId && hash(JSON.stringify([item.ref.bindingId, receipt.requestId])) !== item.operationId) ||
      receipt.libraryId !== this.archive.libraryId
    )
      throw Error('requirement_operation_invalid');
  }
  private async observe(
    item: RequirementUpdate['items'][number],
    status: string,
    receipt: Receipt,
    catalog?: RequirementSources,
  ) {
    this.checkReceipt(item, receipt);
    item.state = receipt.state === 'failed' ? 'failed' : 'uncertain';
    item.error = receipt.error;
    if (item.state === 'failed' && receipt.submissionState === 'not_submitted') item.submissionState = 'not_submitted';
    if (receipt.state === 'verified') {
      try {
        const record = await this.archive.read(item.ref, false, catalog);
        item.observedStatus = record.effectiveStatus;
        if (record.status === status) {
          item.state = 'verified';
          item.error = undefined;
        } else {
          item.state = 'failed';
          item.error = 'requirement_status_changed';
        }
      } catch (error) {
        // A retired mapping can no longer read this row. A temporary
        // failure on the current mapping must keep the original receipt.
        item.state = error instanceof Error && error.message === 'requirement_source_changed' ? 'failed' : 'uncertain';
        item.error = 'requirement_status_readback_unavailable';
      }
    }
  }
  async update(records: (RequirementRef & { expectedDigest?: string })[], status: string, requestId: string) {
    // Repeated UI calls only read the existing intent, even after a lost reply.
    try {
      const prior = this.read(requestId);
      if (prior.status !== status || JSON.stringify(prior.items.map((item) => item.ref)) !== JSON.stringify(records))
        throw Error('request_identity_conflict');
      return prior;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (pendingRequirementWrite(this.pending(), records)) throw Error('capability_receipt_pending');
    if (
      records.length === 0 ||
      records.length > maxStatusBatch ||
      new Set(records.map(requirementKey)).size !== records.length
    )
      throw Error('duplicate_requirement_selection');
    // Use one binding snapshot for this batch. Each CS write still checks the
    // binding revision, live permission and the expected row digest. Older
    // callers without a digest need a separate preflight read.
    const catalog = await this.archive.sources();
    const originals = await checkRows(records, async (ref) => {
      const binding = await this.archive.source(ref, catalog);
      if (!binding.statuses.includes(status)) throw Error('invalid_capability_status');
      const expectedDigest = ref.expectedDigest ?? (await this.archive.read(ref, false, catalog)).contentDigest;
      return { binding, expectedDigest };
    });
    this.current();
    if (pendingRequirementWrite(this.pending(), records)) throw Error('capability_receipt_pending');
    const value: RequirementUpdate = {
      requestId,
      status,
      state: 'pending',
      items: records.map((ref, i) => ({
        ref,
        state: 'pending',
        operationId: hash(JSON.stringify([ref.bindingId, requestId + '-' + i])),
      })),
    };
    try {
      this.write(value, true);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return this.read(requestId);
      throw e;
    }
    activeUpdates.add(this.path(requestId));
    try {
      for (let i = 0; i < value.items.length; i++) {
        const item = value.items[i];
        let receipt: Receipt | undefined;
        try {
          this.current();
          const { binding, expectedDigest } = originals[i];
          item.state = 'uncertain';
          this.write(value);
          receipt = await this.archive.connection.archive<Receipt>(
            this.archive.path(
              `capability-bindings/${encodeURIComponent(item.ref.bindingId)}/requirements/${encodeURIComponent(item.ref.recordId)}`,
            ),
            'PUT',
            {
              bindingRevision: binding.revision,
              requestId: requestId + '-' + i,
              status,
              expectedDigest,
            },
            { timeoutMs: 115_000 },
          );
          await this.observe(item, status, receipt, catalog);
        } catch (e) {
          item.error = e instanceof Error ? e.message : String(e);
          if (item.state === 'pending' || (!receipt && rejectedStatusWrite(e))) {
            item.state = 'failed';
            item.submissionState = 'not_submitted';
          }
          // A dispatched write is unknown until its service receipt is read.
        }
        this.write(value);
        if (item.state !== 'verified') break;
      }
      for (const item of value.items)
        if (item.state === 'pending') {
          item.state = 'failed';
          item.error = 'requirement_update_not_dispatched';
        }
      return this.result(value);
    } finally {
      activeUpdates.delete(this.path(requestId));
    }
  }
  pending() {
    const folder = dirname(this.path(''));
    let files: string[];
    try {
      files = readdirSync(folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    return files
      .filter((file) => file.endsWith('.json'))
      .flatMap((file) => {
        const value: RequirementUpdate = JSON.parse(readFileSync(join(folder, file), 'utf8'));
        return value.items.some((item) => ['pending', 'uncertain'].includes(item.state)) ? [value] : [];
      });
  }
  async reconcile(requestId: string) {
    const value = this.read(requestId);
    if (activeUpdates.has(this.path(requestId))) return value;
    for (const item of value.items)
      if (item.state === 'pending') {
        item.state = 'failed';
        item.error = 'requirement_update_not_dispatched';
      }
    for (const item of value.items.filter((item) => item.state === 'uncertain')) {
      try {
        this.current();
        // The original receipt remains readable after local binding changes.
        let receipt = await this.archive.connection.archive<Receipt>(
          this.archive.path('capability-operations/' + item.operationId),
        );
        if (receipt.state === 'uncertain') {
          this.checkReceipt(item, receipt);
          this.current();
          receipt = await this.archive.connection.archive<Receipt>(
            this.archive.path(`capability-operations/${item.operationId}/reconcile`),
            'POST',
            {},
            { timeoutMs: 55_000 },
          );
        }
        await this.observe(item, value.status, receipt);
      } catch (e) {
        item.error = e instanceof Error ? e.message : String(e);
      }
    }
    return this.result(value);
  }
}
