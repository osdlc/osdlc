// Copies the package.json version into the pack source and the generated pack.json, which
// `changeset version` does not touch. A consumer's `requires` range is checked against the
// version in pack.json.
import { readFileSync, writeFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const yaml = readFileSync('src/pack.yaml', 'utf8')
writeFileSync('src/pack.yaml', yaml.replace(/^version: .*$/m, `version: ${version}`))
const pack = JSON.parse(readFileSync('src/generated/pack.json', 'utf8'))
writeFileSync('src/generated/pack.json', `${JSON.stringify({ ...pack, version }, null, 2)}\n`)
