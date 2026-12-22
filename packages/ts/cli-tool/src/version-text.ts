/**
 * What `--version` prints, shared by `defineApp` and `runMain` so a tool
 * answers the same whichever one handles it.
 */

/**
 * `<name> <version>`, or with `json` the version document. `available`, such
 * as `0.27.1 available: npm i -g tool`, follows the text line in parentheses;
 * the document never has it.
 */
export function renderVersion(
  name: string,
  version: string,
  json: boolean,
  available?: string,
): string {
  if (json)
    return `${JSON.stringify({ schemaVersion: 1, kind: 'version', name, version }, null, 2)}\n`
  return available === undefined ? `${name} ${version}\n` : `${name} ${version} (${available})\n`
}
