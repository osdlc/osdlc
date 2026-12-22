// A small pack on disk, shared by the examples: one kind, an enum, a rule and a relation.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PACK = `pack: notes
version: 0.1.0
description: Notes that cite each other.
enums:
  NoteState: [open, closed]
kinds:
  note:
    description: A note.
    props:
      id: { type: string, pattern: '^N-[0-9]{4}$', required: true }
      state: { enum: NoteState, default: open }
      about: { list: { ref: note }, default: [] }
      closed_on: { type: string, format: date }
    rules:
      - requiredWhen: { prop: closed_on, where: { state: closed } }
    document: { type: note, folder: notes, links: wikilink }
relations:
  cites:
    from: note
    to: note
    inverse: cited_by
`

/** Write the pack into a new folder and return the folder. */
export function writeNotesPack(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'pack-schema-example-')), 'notes')
  mkdirSync(dir)
  writeFileSync(join(dir, 'pack.yaml'), PACK)
  return dir
}
