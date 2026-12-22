import { split } from '@osdlc/frontmatter-lossless'

/**
 * Split a leading YAML frontmatter block from a Markdown document. `body` is
 * byte-exact: its line ends are the file's, so `raw.length - body.length`
 * is the length of the framing a writer must keep. `frontmatter` is for
 * reading, with LF line ends. A BOM is framing and is in neither part.
 *
 * @experimental
 */
export function splitMarkdownFrontmatter(raw: string): { frontmatter: string; body: string } {
  const { yaml, body } = split(raw)
  // `split` leaves the `\r` of every line end on `yaml`, the last one included.
  return { frontmatter: (yaml ?? '').replace(/\r(?=\n|$)/g, ''), body }
}
