import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withProject } from "../server/projects.ts";
import { writeState } from "../server/session-state.ts";
import {
  resolvedArtifactImageAttachments,
  artifactSnapshotContent,
  readStoredArtifact,
  resolveArtifactReference,
  storeArtifactBytes,
} from "../server/artifacts.ts";

test('video artifacts stay binary and never become UTF-8 review text',()=>{
  const root=mkdtempSync(join(tmpdir(),'workbench-video-artifact-')),previous=process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT;
  process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT=root;
  try{
    const bytes=readFileSync(new URL('./fixtures/topic-video.mp4',import.meta.url));
    storeArtifactBytes({id:'selected-video',title:'视频.mp4',kind:'file',mimeType:'video/mp4',bytes});
    const resolved=resolveArtifactReference({id:'selected-video',assetId:'selected-video',kind:'file',required:false},{repositories:[]});
    assert.equal(resolved.binary,true);assert.deepEqual(artifactSnapshotContent(resolved),{binary:true,truncated:false});
    assert.deepEqual(resolvedArtifactImageAttachments([resolved]),[]);
  }finally{if(previous===undefined)delete process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT;else process.env.WORKSPACE_WORKBENCH_ARTIFACT_ROOT=previous;rmSync(root,{recursive:true,force:true});}
});
