#!/usr/bin/env node
// The published entry point: `npx @osdlc/agent-install …` and a plain
// `node ./bin/agent-install.js …` both land here. Requires the built dist/
// (`pnpm run build`). See src/bin.ts.
import '../dist/bin.js'
