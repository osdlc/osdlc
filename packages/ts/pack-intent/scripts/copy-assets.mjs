// Copies the files that tsc does not emit into dist/: the pack's YAML source and the JSON
// Schema file of each kind. dist/ then mirrors src/, as the exports map expects.
import { cpSync, existsSync } from 'node:fs'

for (const path of ['pack.yaml', 'generated/schema']) {
  if (existsSync(`src/${path}`)) cpSync(`src/${path}`, `dist/${path}`, { recursive: true })
}
