/** A problem the validator reports, as data: its code, its place and its message. */

/**
 * Every code of a `ValidationProblem`. A code keeps its meaning and its spelling: to change one is
 * a breaking change. The guide's "Problem codes" says when each is reported.
 */
export const PROBLEM_CODES = [
  'abstract_type_has_folder',
  'copy_missing',
  'copy_more',
  'copy_stale',
  'copy_unexpected',
  'corpus_id_invalid',
  'corpus_misplaced',
  'corpus_name_invalid',
  'data_invalid',
  'field_closed_by_parent',
  'file_not_allowed',
  'file_not_data',
  'file_rules_invalid',
  'fix_skipped',
  'folder_like_parent_type',
  'formats_invalid',
  'id_duplicate',
  'id_invalid',
  'id_mismatch',
  'id_pattern_invalid',
  'id_pattern_mismatch',
  'identity_mismatch',
  'identity_not_checked',
  'keyword_misplaced',
  'level_2_required',
  'level_invalid',
  'link_absolute',
  'link_ambiguous',
  'link_bare_name',
  'link_beyond_reach',
  'link_broken',
  'link_copy_missing',
  'link_encoding_invalid',
  'link_into_parent',
  'link_leaves_corpus',
  'link_not_in_place',
  'link_reference_unknown',
  'prefix_duplicate',
  'prefix_invalid',
  'record_extension_invalid',
  'record_file_duplicate',
  'record_file_name_invalid',
  'record_folder_nested',
  'record_format_not_allowed',
  'ref_ambiguous',
  'ref_beyond_reach',
  'ref_form_invalid',
  'ref_target_invalid',
  'ref_types_invalid',
  'ref_unresolved',
  'ref_value_invalid',
  'root_duplicate',
  'root_key_reserved',
  'root_key_unknown',
  'root_missing',
  'schema_duplicate',
  'schema_empty',
  'schema_invalid',
  'schema_mismatch',
  'schema_misplaced',
  'schema_missing',
  'source_cycle',
  'source_has_errors',
  'source_invalid',
  'source_unresolved',
  'sources_invalid',
  'spec_version_unsupported',
  'symlink_not_followed',
  'type_cycle',
  'type_defined_and_used',
  'type_folder_missing',
  'type_name_duplicate',
  'type_name_invalid',
  'type_unresolved',
  'unreadable',
  'unwritable',
  'uses_ambiguous',
  'uses_invalid',
  'uses_unresolved',
  'version_conflict',
] as const

/**
 * What kind of problem a `ValidationProblem` is, such as `link_broken` or `schema_mismatch`.
 *
 * @experimental
 */
export type ProblemCode = (typeof PROBLEM_CODES)[number]

/**
 * One error or warning of a corpus. `<file>: <field>: <message>` is its line in `errors` or
 * `warnings`.
 *
 * @experimental
 */
export interface ValidationProblem {
  /** An error makes the corpus invalid. A warning does not. */
  severity: 'error' | 'warning'
  /** What kind of problem it is. Match on this, not on `message`, whose wording can change. */
  code: ProblemCode
  /** The file or folder, relative to the corpus root, or `.` for the root. */
  file: string
  /**
   * The field as the line shows it: names joined with `.`, `body` for a link in a Markdown body,
   * or a word in parentheses, such as `(data)`, for a problem in no one field.
   */
  field: string
  /**
   * The field's place in the file's data: property names and list indexes. Empty when the problem
   * is in no one field, or in a file's name and not its data. For a field that is missing, or not
   * allowed, it ends with that field's name.
   */
  path: (string | number)[]
  /** What is wrong, for a person to read. */
  message: string
  /** For a value that fails a JSON Schema: the keyword it fails, such as `required` or `enum`. */
  keyword?: string
}

/** A problem's place in a file's data. */
export type Path = (string | number)[]

/** A problem before it is an error or a warning. */
export type Finding = Omit<ValidationProblem, 'severity'>

/**
 * A finding at `field` of `file`. A field given as a list is its own `path`. One given as a string
 * is a top-level field, unless `path` says otherwise or it is a word in parentheses.
 */
export function finding(
  code: ProblemCode,
  file: string,
  field: string | Path,
  message: string,
  path?: Path,
): Finding {
  const label = typeof field === 'string' ? field : field.join('.')
  const at = path ?? (typeof field !== 'string' ? field : /^\(.*\)$/.test(field) ? [] : [field])
  return { code, file, field: label, path: [...at], message }
}

/** The line that reports `p`. */
export const problemLine = (p: Finding): string => `${p.file}: ${p.field}: ${p.message}`
