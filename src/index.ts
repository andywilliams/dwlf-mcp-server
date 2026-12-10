#!/usr/bin/env node

import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerForProfile } from './register.js';
import { blockApiBase, blockApiKeyFromEnv } from './block/client.js';
import { resolveProfile, blockBackendWarning, PLATFORM_KEY_NOTE, fullInstructions, blockApiInstructions, type ProfileName } from './profiles.js';

// package.json sits one level above dist/ in both a clone and the published tarball.
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

// Tool profile (DWLF-621): `full` by default; `block` for block.dwlf users. Unknown → exit with the reason.
let profile: ProfileName;
let backendWarning: string | undefined;
try {
  profile = resolveProfile(process.argv.slice(2), process.env);
  backendWarning = blockBackendWarning(process.argv.slice(2), process.env, profile);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
// `--block-backend spt` on `block`: removed in 0.79.0, still accepted (published as the 0.78 rollback), never an exit.
if (backendWarning) console.error(backendWarning);

// `block` reads the Block API only (DWLF-876): SPT and DWLF_API_KEY are not used at all. The keys page follows the Block
// API's stage (BLOCK_API_URL), as the client the tools use does. A platform key here is a client set up for the
// platform's Block tools before 0.79.0: its agent hears where they went (PLATFORM_KEY_NOTE), not only stderr.
const platformKey = profile === 'block' && Boolean(process.env.DWLF_API_KEY?.trim());
const instructions = profile === 'block'
  ? blockApiInstructions(blockApiBase(), Boolean(blockApiKeyFromEnv())) + (platformKey ? ` ${PLATFORM_KEY_NOTE}` : '')
  : fullInstructions(Boolean(process.env.DWLF_API_KEY?.trim()));
const server = new McpServer({ name: 'dwlf', version }, { instructions });

if (platformKey) {
  console.error('Note: DWLF_API_KEY is not used by --profile block, which reads the Block API (set DWLF_BLOCK_KEY for a ' +
    'Block API key). The DWLF platform\'s tools (custom events, alerts) are in the full profile since 0.79.0: run ' +
    'without --profile block.');
}
registerForProfile(server, profile);

// Start server with stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
