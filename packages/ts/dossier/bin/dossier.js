#!/usr/bin/env node
// The published entry point: `npx @osdlc/dossier …` and a plain
// `node ./bin/dossier.js …` both land here. Requires the built dist/
// (`pnpm run build`). See src/cli.ts.
import '../dist/cli.js'
