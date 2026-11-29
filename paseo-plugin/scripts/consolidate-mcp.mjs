/** Inspect or migrate only verified Workbench-owned project MCP entries. */
import { resolveProject } from '../server/projects.ts';
import { migrateLegacyProjectMcp } from '../server/mcp-configuration.ts';

const args=process.argv.slice(2), config=args[args.indexOf('--project-config')+1];
if(!args.includes('--project-config')||!config)throw Error('Usage: node --experimental-strip-types scripts/consolidate-mcp.mjs --project-config /path/project.json [--cwd /path] [--apply]');
const project=resolveProject({projectConfig:config}),cwd=args.includes('--cwd')?args[args.indexOf('--cwd')+1]:project.sourceRoot;
const apply=args.includes('--apply'),migrations=migrateLegacyProjectMcp(project,cwd,{dryRun:!apply});
console.log(JSON.stringify({mode:apply?'applied':'preview',projectConfig:project.configPath,migrations},null,2));
