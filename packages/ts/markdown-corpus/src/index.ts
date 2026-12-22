/**
 * `@osdlc/markdown-corpus`: a model of a folder of Markdown notes.
 *
 * A vault is a folder of markdown files linked by Obsidian conventions:
 * `[[wikilinks]]`, `![[embeds]]`, tags, YAML frontmatter. `scanVault` walks
 * one and returns each note's frontmatter, tags, outgoing links, and
 * computed backlinks. The Obsidian app is never involved.
 *
 * The model types are plain interfaces on purpose: any provider that
 * produces the same shape (`createVaultIndex`, an in-memory fixture) can
 * stand in for the scanner.
 *
 * Every export is `@experimental` until the package reaches 1.0.
 *
 * ```ts
 * import { scanVault } from '@osdlc/markdown-corpus'
 *
 * const vault = await scanVault('/path/to/vault')
 * for (const note of vault.notes) console.log(note.file.path, note.links)
 * ```
 */

export {
  scanVault,
  createLinkResolver,
  parseFrontmatter,
  extractInlineTags,
  extractLinks,
  type FileMeta,
  type LinkRef,
  type VaultNote,
  type VaultIndex,
  type ScanOptions,
} from './scan.ts'

export { createVaultIndex, type ExternalNote, type CreateVaultIndexOptions } from './from-data.ts'
