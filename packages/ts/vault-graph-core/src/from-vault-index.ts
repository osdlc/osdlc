import type { VaultIndex } from '@osdlc/markdown-corpus'
import { ATTACHMENT_EXTENSIONS, type GraphSourceAttachment, type GraphSourceNote } from './build.ts'
import { extractFrontmatterLinks, trimFrontmatter } from './frontmatter.ts'

/** `buildGraph`'s full input: `buildGraph(notes, { attachments })`. */
export interface GraphSource {
  notes: GraphSourceNote[]
  attachments: GraphSourceAttachment[]
}

/**
 * Convert `@osdlc/markdown-corpus`'s scan model into `buildGraph`'s neutral
 * input. Markdown notes become source notes (frontmatter links are extracted
 * here — the scan model carries body links only); other indexed files with a
 * known attachment extension become attachments. The scan model does not
 * retain note bodies, so `wordCount` stays 0.
 */
export function fromVaultIndex(index: VaultIndex): GraphSource {
  const notes: GraphSourceNote[] = []
  const attachments: GraphSourceAttachment[] = []
  for (const note of index.notes) {
    const { file } = note
    if (file.ext === 'md') {
      const title = note.properties.title
      notes.push({
        path: file.path,
        title: typeof title === 'string' && title.trim() !== '' ? title : null,
        frontmatter: trimFrontmatter(note.properties),
        bodyLinks: [
          ...note.links.map((l) => ({ target: l.target })),
          ...note.embeds.map((l) => ({ target: l.target, embed: true })),
        ],
        frontmatterLinks: extractFrontmatterLinks(note.properties),
        tags: note.tags,
        size: file.size,
        mtime: file.mtime.getTime(),
        ctime: file.ctime.getTime(),
      })
    } else if (ATTACHMENT_EXTENSIONS.has(file.ext.toLowerCase())) {
      attachments.push({
        path: file.path,
        size: file.size,
        mtime: file.mtime.getTime(),
        ctime: file.ctime.getTime(),
      })
    }
  }
  return { notes, attachments }
}
