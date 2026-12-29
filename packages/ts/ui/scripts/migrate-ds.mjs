#!/usr/bin/env node
/**
 * Renames the old public names of this layer to the `Ds` prefix, in your code.
 *
 *   node node_modules/@osdlc/ui/scripts/migrate-ds.mjs [--write] [--rename-files] [path ...]
 *
 * With no `--write` it prints what it would change and writes nothing. It walks
 * the paths (the current folder by default) and edits `.vue`, `.ts`, `.tsx`,
 * `.js`, `.mjs`, `.css`, `.md`, `.json` and `.html` files. It skips `node_modules`,
 * `.nuxt`, `.output`, `dist` and `.git`. `--rename-files` also renames files whose
 * name is an old name, such as `DButton.vue`.
 *
 * What changes. Names, class names and state keys go by the layer's own lists, tokens and `data-d-*`
 * attributes by their prefix:
 *
 *   DButton, DGridColumn, DOs     the listed components and types gain `Ds`
 *   useDTheme, useDToast          the listed composables gain `Ds`
 *   dSemantics, dGridFits         the listed utilities gain `ds`
 *   D_SCHEMA_FORM                 the listed constants gain `DS_`
 *   --d-bg-base                   becomes --ds-bg-base
 *   --dpe-bg, --dg-row-h          become --ds-pe-bg and --ds-grid-row-h
 *   data-d-zoom                   becomes data-ds-zoom
 *   <d-button>                    a listed component's tag gains `ds-`
 *   .d-quiet-scroll, d-toast-*    the listed class names and state keys gain `ds-`
 *
 * Words such as `DOM`, and class names such as `d-flex`, are not in the lists, so they stay as they are. Review the
 * diff, and run your typecheck, before you commit.
 */
/* oxlint-disable no-console -- a command-line tool reports on stdout and stderr */
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Every old name the layer exported, as the layer named it before the rename. */
export const NAMES = [
  'DAppShell',
  'DAppearanceApi',
  'DAppearanceAttribute',
  'DAppearanceDefaults',
  'DAppearanceMode',
  'DAppearanceProductAxis',
  'DAppearanceSnapshot',
  'DAppearanceState',
  'DAppearanceStore',
  'DAttachmentView',
  'DBadge',
  'DButton',
  'DCaptureBar',
  'DCaptureHint',
  'DCard',
  'DChipChoice',
  'DChipOption',
  'DCommandPalette',
  'DConfirmDialog',
  'DConfirmOptions',
  'DConfirmState',
  'DConflictDialog',
  'DContextMenu',
  'DContrast',
  'DDataGrid',
  'DDataGridCell',
  'DDataGridFile',
  'DDataGridViewSwitch',
  'DDataState',
  'DDateTimeInput',
  'DDensity',
  'DDescriptionItem',
  'DDescriptionList',
  'DDialogBlur',
  'DDialogCloseReason',
  'DEmptyState',
  'DFieldRow',
  'DFileSaveBanners',
  'DFilterChip',
  'DFlatColor',
  'DGrid',
  'DGridColumn',
  'DGridColumnType',
  'DGridDelimitedRead',
  'DGridEdit',
  'DGridEditTarget',
  'DGridFileView',
  'DGridHeaderEdit',
  'DGridLink',
  'DGridRaw',
  'DGridRecord',
  'DGridRecordsInput',
  'DGridRecordsOptions',
  'DGridRow',
  'DGridSort',
  'DGridSource',
  'DGridSourceAlign',
  'DGridSourceIssue',
  'DGridTableRead',
  'DGridValue',
  'DIconButton',
  'DIconRendering',
  'DIconStyle',
  'DImageViewer',
  'DInput',
  'DKbd',
  'DListRow',
  'DMediaFrame',
  'DMenu',
  'DMenuGroup',
  'DMenuItem',
  'DMenuRow',
  'DMeterRow',
  'DNavbar',
  'DNumberStepper',
  'DOs',
  'DPage',
  'DPageHeader',
  'DPaletteModifiers',
  'DPaletteScope',
  'DPaneRadius',
  'DPanelIndicator',
  'DPathChange',
  'DPathChangeTree',
  'DPathStyle',
  'DPropertyDateFormats',
  'DPropertyEdit',
  'DPropertyEditor',
  'DPropertyInput',
  'DPropertyKind',
  'DPropertyProblem',
  'DPropertyRow',
  'DPropertyRowData',
  'DPropertyRowMode',
  'DPropertySaveProblem',
  'DQuickPick',
  'DRadius',
  'DRail',
  'DResolvedTheme',
  'DRowList',
  'DSchema',
  'DSchemaArray',
  'DSchemaField',
  'DSchemaFieldEmits',
  'DSchemaFieldProps',
  'DSchemaForm',
  'DSchemaFormContext',
  'DSchemaHostField',
  'DSchemaHostFieldAttrs',
  'DSchemaHostFieldOptions',
  'DSchemaIssue',
  'DSchemaIssues',
  'DSchemaKind',
  'DSchemaLeafKind',
  'DSchemaMap',
  'DSchemaNode',
  'DSchemaObject',
  'DSchemaRaw',
  'DSchemaScalar',
  'DSchemaSection',
  'DSchemaUnion',
  'DSchemaUnwritten',
  'DSelect',
  'DSettingRow',
  'DShadow',
  'DSidebar',
  'DSize',
  'DStatGrid',
  'DStatTile',
  'DStatusBar',
  'DStatusDot',
  'DSurface',
  'DSurfaceSection',
  'DTabStrip',
  'DTabStripTab',
  'DTable',
  'DTagInput',
  'DThemeBuiltIn',
  'DThemeDefinition',
  'DThemeId',
  'DThemePreference',
  'DToast',
  'DToastAction',
  'DToastItem',
  'DToastOptions',
  'DToastPauseSource',
  'DToastShorthandOptions',
  'DToolbar',
  'DVizChromeKey',
  'DVizMode',
  'DVizPalette',
  'D_APPEARANCE_DEFAULTS',
  'D_APPEARANCE_STORAGE_KEY',
  'D_DENSITIES',
  'D_ROW_LIST_DIVIDED',
  'D_SCHEMA_FORM',
  'D_VIZ_CATEGORICAL_TOKENS',
  'D_VIZ_CHROME_TOKENS',
  'D_VIZ_RAMP_TOKENS',
  'dGrid',
  'dGridApplyEdit',
  'dGridCheckboxText',
  'dGridCoerce',
  'dGridColumnIndex',
  'dGridCompare',
  'dGridFits',
  'dGridFromDelimited',
  'dGridFromRecords',
  'dGridFromTable',
  'dGridInferType',
  'dGridIsEmpty',
  'dGridRawField',
  'dGridRawHeader',
  'dGridRowIndex',
  'dGridSortRows',
  'dGridText',
  'dSemantics',
  'dTabSet',
  'useDConfirm',
  'useDConfirmPreference',
  'useDOs',
  'useDTheme',
  'useDToast',
]

const SKIP = new Set(['node_modules', '.nuxt', '.output', 'dist', '.git'])
const EXTENSIONS = new Set(['.vue', '.ts', '.tsx', '.js', '.mjs', '.css', '.md', '.json', '.html'])

/** The new name for one old name. */
export function renamed(name) {
  if (name.startsWith('D_')) return `DS_${name.slice(2)}`
  if (name.startsWith('use')) return `useDs${name.slice(4)}`
  if (name.startsWith('d')) return `ds${name.slice(1)}`
  return `Ds${name.slice(1)}`
}

const byName = new Map(NAMES.map((name) => [name, renamed(name)]))
const longestFirst = [...NAMES].sort((a, b) => b.length - a.length)
const NAME_PATTERN = new RegExp(`\\b(?:${longestFirst.join('|')})\\b`, 'g')
const TOKEN_PATTERN = /(?<![A-Za-z0-9_-])--d(pe|g)?-/g
const TOKEN_REPLACEMENT = { '': '--ds-', pe: '--ds-pe-', g: '--ds-grid-' }

/** Class names, id prefixes and state keys the layer owned, each without its `d-`. */
const CLASSES = [
  'appearance',
  'command-palette',
  'os-detected',
  'os-override',
  'os-stamped',
  'quick-pick',
  'quiet-scroll',
  'text-caption',
  'text-micro',
  'toast',
]
const CLASS_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_-])d-(?=(?:${CLASSES.join('|')})(?![A-Za-z0-9]))`,
  'g',
)

/** `DButton` as the rest of its kebab-case tag, `button`. */
const kebab = (name) =>
  name
    .slice(1)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
const TAGS = NAMES.filter((name) => /^D[A-Z]/.test(name)).map(kebab)
const TAG_PATTERN = new RegExp(`(?<=</?)d-(?=(?:${TAGS.join('|')})(?![A-Za-z0-9-]))`, 'g')

/** Applies every rule to one file's text. */
export function migrate(text) {
  return text
    .replace(NAME_PATTERN, (name) => byName.get(name))
    .replace(TOKEN_PATTERN, (_, kind = '') => TOKEN_REPLACEMENT[kind])
    .replace(/data-d-(?=[a-z])/g, 'data-ds-')
    .replace(CLASS_PATTERN, 'ds-')
    .replace(TAG_PATTERN, 'ds-')
}

function* walk(path) {
  const info = statSync(path)
  if (info.isFile()) {
    if (EXTENSIONS.has(extname(path)) && basename(path) !== 'migrate-ds.mjs') yield path
    return
  }
  for (const entry of readdirSync(path)) {
    if (!SKIP.has(entry)) yield* walk(join(path, entry))
  }
}

/** The new file name for `file`, or null when its name is not an old name. */
export function renamedFile(file) {
  const base = basename(file)
  const stem = base.slice(0, base.indexOf('.') === -1 ? undefined : base.indexOf('.'))
  const next = byName.get(stem)
  return next === undefined ? null : join(dirname(file), next + base.slice(stem.length))
}

function main(argv) {
  const write = argv.includes('--write')
  const rename = argv.includes('--rename-files')
  const paths = argv.filter((arg) => !arg.startsWith('--'))
  let changed = 0
  for (const root of paths.length === 0 ? ['.'] : paths) {
    if (!existsSync(root)) {
      console.error(`migrate-ds: no such path: ${root}`)
      process.exitCode = 1
      continue
    }
    for (const file of Array.from(walk(root))) {
      const before = readFileSync(file, 'utf8')
      const after = migrate(before)
      if (after !== before) {
        changed += 1
        console.log(`${write ? 'edit' : 'would edit'} ${file}`)
        if (write) writeFileSync(file, after)
      }
      const target = rename ? renamedFile(file) : null
      if (target !== null) {
        console.log(`${write ? 'rename' : 'would rename'} ${file} -> ${target}`)
        if (write) renameSync(file, target)
      }
    }
  }
  console.log(`migrate-ds: ${changed} file(s) ${write ? 'edited' : 'would change'}`)
}

// By real path: pnpm links `node_modules/@osdlc/ui`, and Node gives this module's URL with links
// resolved but `argv[1]` as it was typed.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}
