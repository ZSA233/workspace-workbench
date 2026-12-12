import type { z } from 'zod';
import { installationPreview, type installationHealth } from '../../shared/skill-management.ts';
import { ArchiveServiceError, type CommunicationsConnection } from '../communications-connection.ts';
import { digest } from '../session-state.ts';
import { communicationsSkillPath, skillGrant } from './communications-contract.ts';

export type InstalledGrant = Pick<z.infer<typeof skillGrant>, 'revision' | 'installationId' | 'authorityDigest'>;
type Source = {connection: CommunicationsConnection; current: () => void};
export class RemoteInstallation {
  private source: Source;
  private consumerId: string;
  private id: string;
  private path: string;
  constructor(source: Source, consumerId: string, id: string) {
    this.source = source;
    this.consumerId = consumerId;
    this.id = id;
    this.path = communicationsSkillPath(id);
  }
  async preview(version: string) {
    const query = new URLSearchParams({consumerId: this.consumerId, version});
    const value = installationPreview.parse(await this.source.connection.archive(this.path + '/installation-preview?' + query));
    this.source.current();
    if (value.consumerId !== this.consumerId || value.skillId !== this.id || value.version !== version) throw Error('skill_preview_mismatch');
    return value;
  }
  private grant(value: unknown) {
    const entry = skillGrant.parse(value);
    this.source.current();
    if (entry.consumerId !== this.consumerId || entry.skillId !== this.id) throw Error('skill_installation_mismatch');
    return entry;
  }
  async read() {
    const query = new URLSearchParams({consumerId: this.consumerId});
    try { return this.grant(await this.source.connection.archive(this.path + '/installations?' + query)); }
    catch (error) {
      if (error instanceof ArchiveServiceError && error.code === 404 && error.message.includes('agent_skill_installation_missing')) return;
      throw error;
    }
  }
  async health(version: string, grant?: InstalledGrant): Promise<z.infer<typeof installationHealth>> {
    const id = this.id;
    try {
      const live = await this.read();
      if (!live?.enabled) return {id, state:'inactive'};
      if (live.version !== version || live.installationId !== grant?.installationId || live.revision !== grant.revision ||
          live.available === false || (grant.authorityDigest && live.authorityDigest !== grant.authorityDigest)) {
        return {id, state:'changed', reason:live.unavailableReason};
      }
      return {id, state:live.available === true ? 'ready' : 'unknown'};
    } catch { return {id, state:'unknown'}; }
  }
  async configure(version: string, preview?: { authorityDigest: string; installationRevision: number }) {
    const existing = await this.read();
    const revision = existing?.revision ?? 0;
    if (preview && revision !== preview.installationRevision) throw Error('skill_installation_revision_changed');
    if (!preview && !existing?.enabled) return existing;
    const request = {consumerId:this.consumerId, version:preview ? version : existing!.version, enabled:Boolean(preview),
      revision, ...(preview ? {authorityDigest:preview.authorityDigest} : {})};
    const matches = (grant?: z.infer<typeof skillGrant>) => grant && grant.version === request.version &&
      grant.enabled === request.enabled && grant.revision > revision && (!existing || existing.installationId === grant.installationId) &&
      (!preview || (grant.authorityDigest === preview.authorityDigest && grant.available !== false));
    this.source.current();
    let grant;
    try {
      grant = this.grant(await this.source.connection.archive(this.path + '/installations','POST',{
        ...request, requestId:'workbench:' + digest([this.id,request]),
      }));
    } catch (error) {
      if (error instanceof ArchiveServiceError) throw error;
      grant = await this.read();
      if (!matches(grant)) throw error;
    }
    if (!matches(grant)) throw Error('skill_installation_mismatch');
    return grant;
  }
}
