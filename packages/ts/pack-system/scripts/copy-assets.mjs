// Copies the files that tsc does not emit into dist/: the pack's YAML source and the JSON
// Schema file of each kind. dist/ then mirrors src/, as the exports map expects.
import { cpSync } from 'node:fs'

const FROM_SRC = ['pack.yaml', 'relations.yaml', 'kinds', 'generated/schema']
for (const path of FROM_SRC) {
  cpSync(`src/${path}`, `dist/${path}`, { recursive: true })
}
