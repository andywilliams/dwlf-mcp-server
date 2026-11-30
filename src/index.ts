#!/usr/bin/env node

import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerForProfile } from './register.js';
import { blockApiBase, blockApiKeyFromEnv } from './block/client.js';
import { resolveProfile, resolveBlockBackend, BLOCK_TOOLS, PROFILE_INSTRUCTIONS, PLATFORM_KEY_NOTE, blockApiInstructions, type ProfileName, type BlockBackend } from './profiles.js';

// package.json sits one level above dist/ in both a clone and the published tarball.
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

// Tool profile (DWLF-621): `full` by default; `block` for block.dwlf users. Unknown → exit with the reason.
let profile: ProfileName;
let backend: BlockBackend;
try {
  profile = resolveProfile(process.argv.slice(2), process.env);
  backend = resolveBlockBackend(process.argv.slice(2), process.env, profile);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

// The keys page follows the Block API's stage (BLOCK_API_URL), as the client the tools use does. A platform key on this
// backend is a client set up before 0.78.0: its agent hears it too (PLATFORM_KEY_NOTE), not only stderr.
const platformKey = Boolean(process.env.DWLF_API_KEY?.trim());
const instructions = backend === 'block-api'
  ? blockApiInstructions(blockApiBase(), Boolean(blockApiKeyFromEnv())) + (platformKey ? ` ${PLATFORM_KEY_NOTE}` : '')
  : PROFILE_INSTRUCTIONS[profile];
const server = new McpServer({ name: 'dwlf', version }, instructions ? { instructions } : undefined);

// On the block-api backend (DWLF-876) SPT and DWLF_API_KEY are not used at all.
if (backend === 'block-api' && platformKey) {
  // Since 0.78.0 `--profile block` defaults to block-api: a client set up with only a DWLF key is told how to get the old
  // tools back for the rollback release.
  console.error('Note: DWLF_API_KEY is not used on the block-api backend, the default for --profile block since 0.78.0 ' +
    `(set DWLF_BLOCK_KEY for a Block API key). For the previous ${BLOCK_TOOLS.size} tools on the DWLF platform, add --block-backend spt ` +
    '(kept for one release).');
}
registerForProfile(server, profile, backend);

// Start server with stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
