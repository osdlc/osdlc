import type { EditorPlugin } from '../plugin.ts'
import { attachmentsPlugin } from './attachments.ts'
import { calloutsPlugin } from './callouts.ts'
import { codeFencesPlugin } from './code-fences.ts'
import { editorPlugin } from './editor.ts'
import { embedsPlugin } from './embeds.ts'
import { emphasisPlugin } from './emphasis.ts'
import { headingsPlugin } from './headings.ts'
import { hrPlugin } from './hr.ts'
import { htmlBlocksPlugin } from './html-blocks.ts'
import { inlineCodePlugin } from './inline-code.ts'
import { linksPlugin } from './links.ts'
import { listsPlugin } from './lists.ts'
import { mathPlugin } from './math.ts'
import { mermaidPlugin } from './mermaid.ts'
import { slashPlugin } from './slash.ts'
import { tablesPlugin } from './tables.ts'
import { tagsPlugin } from './tags.ts'
import { tasksPlugin } from './tasks.ts'
import { wikilinksPlugin } from './wikilinks.ts'

/**
 * Built-in plugins in dispatch order. The ids are fixed. `core.mermaid` sits
 * before `core.code-fences` so it can claim `mermaid` fences.
 */
export const BUILTIN_PLUGINS: readonly EditorPlugin[] = [
  headingsPlugin,
  emphasisPlugin,
  inlineCodePlugin,
  wikilinksPlugin,
  embedsPlugin,
  linksPlugin,
  tagsPlugin,
  tasksPlugin,
  listsPlugin,
  hrPlugin,
  calloutsPlugin,
  tablesPlugin,
  mathPlugin,
  mermaidPlugin,
  codeFencesPlugin,
  htmlBlocksPlugin,
  slashPlugin,
  attachmentsPlugin,
  editorPlugin,
]
