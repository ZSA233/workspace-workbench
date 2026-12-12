// Release automation operates on immutable upstream commits. Building is an
// isolated CI concern; consumers only need the published archive/descriptor.
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const stableVersion=/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
export function recipeIdentity(recipe, version) {
  if (recipe.schema!==1 || !/^[a-z0-9-]+$/.test(recipe.id) || typeof version!=='string' || version.trim()!==version || !stableVersion.test(version) || !/^wb\.\d+$/.test(recipe.recipe_version)) throw new Error('Invalid stable source or recipe version');
  return {version:`${version}-${recipe.recipe_version}`,tag:`${recipe.id}-web-v${version}-${recipe.recipe_version}`};
}
async function github(path, options={}) {
  const response=await fetch(`https://api.github.com/${path}`,{...options,signal:AbortSignal.timeout(30_000),headers:{Accept:'application/vnd.github+json',...(process.env.GH_TOKEN?{Authorization:`Bearer ${process.env.GH_TOKEN}`}:{})}});
  if (response.status===404) return null;
  if (!response.ok) throw new Error(`GitHub API status ${response.status}`);
  return response.json();
}
export async function findRelease(repository,tag,api=github) {
  const published=await api(`repos/${repository}/releases/tags/${tag}`);
  if(published)return published;
  // A draft does not create its tag ref until publication, so GitHub's
  // release-by-tag REST endpoint can return 404 for an existing draft.
  for(let page=1;page<=10;page++) {
    const releases=await api(`repos/${repository}/releases?per_page=100&page=${page}`);
    if(!Array.isArray(releases))throw new Error('Release inventory unavailable');
    const matches=releases.filter(release=>release.tag_name===tag);
    if(matches.length>1)throw new Error('Ambiguous release drafts require operator review');
    if(matches.length)return matches[0];
    if(releases.length<100)return null;
  }
  throw new Error('Release inventory exceeds lookup limit');
}
export function verifyExisting(descriptor,identity,recipe,commit,inventory) {
  if(descriptor.schema!==1||descriptor.version!==identity.version||descriptor.source_commit!==commit||descriptor.recipe_version!==recipe.recipe_version)throw new Error('Published version or upstream tag drift');
  if(inventory&&JSON.stringify(Object.entries(descriptor.recipe_files||{}).sort())!==JSON.stringify(Object.entries(inventory).sort()))throw new Error('Recipe changed without a new recipe version');
}
async function recipeInventory(id) {
  const directory=resolve(root,`web-assets/recipes/${id}`),files={};
  async function walk(relative='') {
    for(const entry of await readdir(resolve(directory,relative),{withFileTypes:true})) {
      const name=relative?`${relative}/${entry.name}`:entry.name;
      if(entry.isDirectory())await walk(name);
      else if(entry.isFile())files[name]=createHash('sha256').update(await readFile(resolve(directory,name))).digest('hex');
      else throw new Error('Recipe must contain regular files');
    }
  }
  await walk();return files;
}
// A negative result applies only to this exact source and recipe, never a whole version range.
export function preflightKey(lock) {
  const files = Object.entries(lock.recipe_files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return `web-incompatible-v1-${lock.source_commit}-${hash}`;
}
export async function resolveRelease(recipe, version, repository,inventory) {
  const latest=await github(`repos/${recipe.repository}/releases/${version?`tags/v${version}`:'latest'}`);
  if(!latest||latest.draft||latest.prerelease||!/^v\d+\.\d+\.\d+$/.test(latest.tag_name)) throw new Error('Stable upstream release required');
  const upstream=latest.tag_name.slice(1), identity=recipeIdentity(recipe,upstream);
  const reference=await github(`repos/${recipe.repository}/git/ref/tags/${latest.tag_name}`);
  if(!reference)throw new Error('Upstream tag unavailable');
  let object=reference.object;
  for(let depth=0;object.type==='tag'&&depth<5;depth++)object=(await github(`repos/${recipe.repository}/git/tags/${object.sha}`)).object;
  if(object.type!=='commit'||!/^[a-f0-9]{40}$/.test(object.sha))throw new Error('Immutable upstream commit required');
  const existing=await findRelease(repository,identity.tag);
  if(existing) {
    if(existing.draft||!existing.assets.some(a=>a.name==='frontend-release.json')||!existing.assets.some(a=>a.name==='SHA256SUMS')) throw new Error('Incomplete existing release requires operator review');
    const metadata=existing.assets.find(a=>a.name==='frontend-release.json');
    const response=await fetch(metadata.browser_download_url,{signal:AbortSignal.timeout(30_000)});
    if(!response.ok)throw new Error('Published descriptor unavailable');
    const raw=await response.text();if(Buffer.byteLength(raw)>1024*1024)throw new Error('Published descriptor too large');
    const descriptor=JSON.parse(raw);verifyExisting(descriptor,identity,recipe,object.sha,inventory);
    const archive=existing.assets.find(a=>a.name===descriptor.archive?.name);
    if(!archive||archive.digest&&archive.digest!==`sha256:${descriptor.archive.sha256}`)throw new Error('Published archive identity drift');
    return {...identity,upstream_version:upstream,exists:true};
  }
  return {...identity,exists:false,schema:1,recipe:recipe.id,recipe_files:inventory,upstream_version:upstream,source_commit:object.sha,source_url:`https://codeload.github.com/${recipe.repository}/tar.gz/${object.sha}`,builder_commit:process.env.GITHUB_SHA||null};
}
export function verifyPublication(lock,descriptor, files) {
  if(!/^[A-Za-z0-9._-]+\.(?:tar\.gz|zip)$/.test(descriptor.archive?.name||''))throw new Error('Unsafe archive name');
  if(lock.builder_commit&&descriptor.builder_commit!==lock.builder_commit)throw new Error('Builder commit mismatch');
  if(descriptor.schema!==1||descriptor.version!==lock.version||descriptor.source_commit!==lock.source_commit||descriptor.recipe_version!==lock.version.split('-').slice(1).join('-'))throw new Error('Release identity mismatch');
  if(!files.has(descriptor.archive.name)||createHash('sha256').update(files.get(descriptor.archive.name)).digest('hex')!==descriptor.archive.sha256)throw new Error('Release archive checksum mismatch');
}
export function verifyRuntime(lock,descriptor,runtime) {
  if (typeof lock.upstream_version!=='string' || lock.upstream_version.trim()!==lock.upstream_version || !stableVersion.test(lock.upstream_version) || runtime.version!==lock.upstream_version ||
      !Array.isArray(descriptor.compatible_runtimes?.[runtime.name]) ||
      !descriptor.compatible_runtimes[runtime.name].includes(runtime.version)) throw new Error('Verified runtime must match the locked upstream and release compatibility');
}
export function verifyUploadedAssets(files,assets) {
  if(assets.length!==files.size)throw new Error('Incomplete release assets');
  for(const [name,bytes] of files) {
    const asset=assets.find(a=>a.name===name);
    if(!asset||asset.state!=='uploaded'||asset.size!==bytes.length||asset.digest!==`sha256:${createHash('sha256').update(bytes).digest('hex')}`)throw new Error('Uploaded release checksum mismatch');
  }
}
async function main(){
 const [command,...args]=process.argv.slice(2);const opts=new Map();for(let i=0;i<args.length;i+=2)opts.set(args[i],args[i+1]);
 if(command==='verify-tag') {
   const lock=JSON.parse(await readFile(resolve(opts.get('--lock')),'utf8'));
   if(!/^[a-z0-9-]+-web-v\d+\.\d+\.\d+-wb\.\d+$/.test(lock.tag)||!/^[a-f0-9]{40}$/.test(lock.builder_commit||''))throw new Error('Invalid builder tag identity');
   let reference=await github(`repos/${process.env.GITHUB_REPOSITORY}/git/ref/tags/${lock.tag}`);
   if(reference){let object=reference.object;for(let i=0;object.type==='tag'&&i<5;i++)object=(await github(`repos/${process.env.GITHUB_REPOSITORY}/git/tags/${object.sha}`)).object;if(object.type!=='commit'||object.sha!==lock.builder_commit)throw new Error('Existing tag points to a different builder commit');}
   return;
 }
 if(command!=='resolve')throw new Error('Use resolve or verify-tag');
 const id=opts.get('--recipe')||'paseo';if(!/^[a-z0-9-]+$/.test(id))throw new Error('Invalid recipe');
 const recipe=JSON.parse(await readFile(resolve(root,`web-assets/recipes/${id}/recipe.json`),'utf8'));
 const lock=await resolveRelease(recipe,opts.get('--version'),process.env.GITHUB_REPOSITORY||'ZSA233/workspace-workbench',await recipeInventory(id));
 const output=resolve(opts.get('--output')||resolve(root,'.local/web-release/lock.json'));await mkdir(resolve(output,'..'),{recursive:true});await writeFile(output,JSON.stringify(lock,null,2)+'\n');
 if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,`tag=${lock.tag}\nversion=${lock.version}\nupstream_version=${lock.upstream_version}\nneeded=${!lock.exists}\npreflight_key=${lock.exists ? "" : preflightKey(lock)}\n`,{flag:'a'});
 console.log(`${lock.tag}: ${lock.exists?'already published':'ready to build'}`);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
