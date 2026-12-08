import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const {releaseOwnsVerification}: {
 releaseOwnsVerification(root: string, event: string): boolean;
} = await import(new URL('../../scripts/ci-source-scope.mjs', import.meta.url).href);

test('only an exact version tag replaces the duplicate push check; new source and PRs still verify',()=>{
 const root=mkdtempSync(join(tmpdir(),'wb-ci-scope-'));
 const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
 try{
  git('init','-qb','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');writeFileSync(join(root,'VERSION'),'1.2.3\n');git('add','.');git('commit','-qm','version');
  assert.equal(releaseOwnsVerification(root,'push'),false);
  git('tag','-a','v1.2.3','-m','Release');assert.equal(releaseOwnsVerification(root,'push'),true);assert.equal(releaseOwnsVerification(root,'pull_request'),false);
  writeFileSync(join(root,'source'),'changed');git('add','.');git('commit','-qm','new source');assert.equal(releaseOwnsVerification(root,'push'),false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
