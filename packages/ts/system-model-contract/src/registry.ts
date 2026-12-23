/**
 * The system model's vocabulary: concerns, layers, kinds, relations, aspect categories,
 * evidence kinds and identity schemes. Kinds, relations and aspect categories are aligned to
 * the external standards they borrow from.
 *
 * The vocabulary is the system pack (`@osdlc/pack-system`); this module reads it into the
 * shapes its callers use. Concerns, layers, aspect categories and evidence kinds are the
 * pack's enums, their extra fields each value's `meta`; a kind's label, layer, origin,
 * materialization and alignments are its `meta`, its parents the targets of its `parent` ref.
 * Kept here, not in the pack: the identity schemes, the standards, and two example
 * refinements that belong to provider packs.
 *
 * It is a draft: alignments marked `provisional` have not been checked against the
 * standard's text.
 */
import json from '@osdlc/pack-system/pack.json' with { type: 'json' }
// The `./ir` subpath, not the root: the root also exports the compiler, which needs node:fs,
// and this module is bundled into browser views.
import type { Pack, Prop } from '@osdlc/pack-schema'
import { localName } from '@osdlc/pack-schema/ir'

/**
 * How closely one of ours matches a standard's element: the same thing, a narrower one, or an
 * overlap.
 *
 * @experimental
 */
export type Fit = 'equal' | 'refines' | 'partial'

/**
 * How one of our kinds, relations or aspect categories corresponds to a standard's element.
 *
 * @experimental
 */
export interface Alignment {
  /** Key into {@link STANDARDS}. */
  std: string
  /** The standard's element, attribute or relationship name. */
  element: string
  fit: Fit
  note?: string
  /** True until checked against the standard's own text. */
  provisional?: boolean
}

/**
 * A modelling concern: a way of looking at a system, such as business or built.
 *
 * @experimental
 */
export interface Concern {
  id: string
  label: string
  summary: string
}

/**
 * A layer within a concern.
 *
 * @experimental
 */
export interface Layer {
  id: string
  concern: string
  label: string
  summary: string
}

/**
 * How instances of a kind come to exist. Separate from `origin`, which says who decides
 * what is true.
 *
 * - `persisted`: written to the model store and kept until changed.
 * - `snapshot`: produced by a scan and kept per (repo, revision, producer).
 * - `on_demand`: never stored. Computed from its source of truth (a `moon.yml`, a
 *   `package.json`, a lockfile) when a query needs it, cached by fingerprint at most.
 *   The kind and its ids are still part of the model, so other elements can refer to an
 *   instance that nothing has materialized; the reference resolves when it is read.
 *
 * Every kind is optional for a project. A model holds what its producers and authors chose
 * to capture; an empty layer means "not captured", not "absent".
 *
 * @experimental
 */
export type Materialization = 'persisted' | 'snapshot' | 'on_demand'

/**
 * One kind of element.
 *
 * @experimental
 */
export interface Kind {
  id: string
  layer: string
  label: string
  summary: string
  /** Kinds that may contain this one (the containment tree). */
  parents?: string[]
  /** The single core kind this refines, if it is a refinement. */
  refines?: string
  /** Where instances come from by default. */
  origin: 'authored' | 'observed' | 'either'
  /** Defaults by origin: authored is persisted, otherwise snapshot. See {@link materializationOf}. */
  materialize?: Materialization
  aligns: Alignment[]
  /** The props the pack declares on the kind beyond its id and parent, in order. */
  props?: KindProp[]
}

/**
 * One prop of a kind, as the reference page lists it.
 *
 * @experimental
 */
export interface KindProp {
  name: string
  /** The prop's type, spelled briefly: `string`, `Count`, `ref repo`, `list of ToolRole`. */
  type: string
  required: boolean
  description?: string
}

/**
 * One type of relation between kinds, with its inverse.
 *
 * @experimental
 */
export interface Relation {
  id: string
  inverse: string
  /** Kinds, or `['*']` for any kind. */
  from: string[]
  /** Kinds, or `['*']` for any kind. */
  to: string[]
  summary: string
  refines?: string
  aligns: Alignment[]
}

/**
 * A family of aspects. An aspect describes a technology an element uses (a language, a
 * framework, a runtime) rather than being an element itself, so it is an attribute with
 * evidence, not a kind. An aspect id is namespaced by category (`lang:scala`) and may carry
 * a version (`runtime:node@22`), or is a bare category (`test`).
 *
 * @experimental
 */
export interface AspectCategory {
  id: string
  label: string
  summary: string
  /** Kinds an aspect of this category can sit on. */
  on: string[]
  examples: string
  /** The `AspectId`s of `@osdlc/system-model` that fall in this category. */
  existing?: string[]
  aligns: Alignment[]
}

/**
 * A kind of evidence, such as a manifest or a lockfile, with its status.
 *
 * @experimental
 */
export interface EvidenceKindDef {
  id: string
  label: string
  summary: string
  examples: string
  status: 'existing' | 'proposed'
}

/**
 * How the elements of one layer, or the authored ones, are identified, with an example.
 *
 * @experimental
 */
export interface IdScheme {
  /**
   * A layer's id, or `authored` for the elements people write, whatever their layer. Of those, only
   * `capability` has an id form in the pack so far.
   */
  layer: string
  scheme: string
  example: string
  std?: string
}

/**
 * An external standard the registry aligns to.
 *
 * @experimental
 */
export interface Standard {
  id: string
  name: string
  version: string
  steward: string
  licence: string
  url: string
  covers: string
  /** Elements of the standard with no counterpart in our model. */
  unmapped?: string[]
}

const pack = json as unknown as Pack
const values = (name: string) => pack.enums[name]!.map((v) => ({ v, meta: v.meta ?? {} }))

/**
 * The modelling concerns, read from the pack's `Concern` enum.
 *
 * @experimental
 */
export const CONCERNS: Concern[] = values('Concern').map(({ v, meta }) => ({
  id: v.value,
  label: meta.label as string,
  summary: v.description!,
}))

/**
 * The layers, each in one concern, read from the pack's `Layer` enum.
 *
 * @experimental
 */
export const LAYERS: Layer[] = values('Layer').map(({ v, meta }) => ({
  id: v.value,
  concern: meta.concern as string,
  label: meta.label as string,
  summary: v.description!,
}))

/** A prop's type in a few words, for the reference page. */
function typeOf(p: Prop): string {
  const base = (): string => {
    if (p.list) return `list of ${typeOf(p.list)}`
    if (p.map) return `map of ${typeOf(p.map)}`
    if (p.ref) return `ref ${p.ref.map(localName).join(' | ')}`
    if (Array.isArray(p.enum)) return p.enum.join(' | ')
    if (p.enum !== undefined) return localName(p.enum)
    return p.type === undefined ? 'string' : localName(p.type)
  }
  return p.nullable ? `${base()} or null` : base()
}

/**
 * Example refinements from provider profiles. A kind's name has no `.`; these belong in an
 * `aws` and a `k8s` pack, where their qualified names are these ids. Placed after `secret`, as
 * the registry has always listed them: the reference page shows kinds in this order.
 */
const PROFILE_KINDS: Kind[] = [
  {
    id: 'aws.rds_instance',
    layer: 'infra',
    label: 'AWS RDS instance',
    summary: 'Example refinement from a provider profile.',
    refines: 'datastore',
    origin: 'observed',
    aligns: [
      { std: 'tosca', element: 'derived_from', fit: 'equal', note: 'Refinement mechanism.' },
    ],
  },
  {
    id: 'k8s.service',
    layer: 'network',
    label: 'Kubernetes Service',
    summary: 'Example refinement from the k8s profile.',
    refines: 'endpoint',
    origin: 'observed',
    aligns: [{ std: 'otel', element: 'k8s.*', fit: 'partial' }],
  },
]

const ENVELOPE = new Set(['id', 'parent'])

const PACK_KINDS: Kind[] = Object.entries(pack.kinds).map(([id, k]): Kind => {
  const meta = k.meta as Pick<Kind, 'label' | 'layer' | 'origin' | 'materialize' | 'aligns'>
  const parents = k.props.parent?.ref
  const props = Object.entries(k.props)
    .filter(([name]) => !ENVELOPE.has(name))
    .map(([name, p]) => ({
      name,
      type: typeOf(p),
      required: p.required === true,
      ...(p.description !== undefined && { description: p.description }),
    }))
  return {
    id,
    layer: meta.layer,
    label: meta.label,
    summary: k.description!,
    ...(parents && { parents: parents.map(localName) }),
    origin: meta.origin,
    ...(meta.materialize && { materialize: meta.materialize }),
    aligns: meta.aligns,
    ...(props.length && { props }),
  }
})

const at = PACK_KINDS.findIndex((k) => k.id === 'secret') + 1
/**
 * Every kind of element: the pack's kinds, plus two example provider refinements.
 *
 * @experimental
 */
export const KINDS: Kind[] = [...PACK_KINDS.slice(0, at), ...PROFILE_KINDS, ...PACK_KINDS.slice(at)]

/**
 * A kind's materialization: its own `materialize` when set, else `persisted` for an authored kind
 * and `snapshot` for any other.
 *
 * @experimental
 */
export function materializationOf(k: Kind): Materialization {
  return k.materialize ?? (k.origin === 'authored' ? 'persisted' : 'snapshot')
}

/** The pack's containment relation, which each child's `parent` stores. */
const CONTAINMENT = 'contained_by'

/**
 * The pack's relations. The pack names containment from the child, `contained_by`; the
 * registry reads it parent to child, by its inverse, `contains`. The props the pack declares
 * on a relation's edges are not listed here.
 *
 * @experimental
 */
export const RELATIONS: Relation[] = Object.entries(pack.relations).map(([id, r]) => {
  const meta = r.meta as Pick<Relation, 'refines' | 'aligns'>
  const ends = { from: r.from.map(localName), to: r.to.map(localName) }
  const named =
    id === CONTAINMENT
      ? { id: r.inverse!, inverse: id, from: ends.to, to: ends.from }
      : { id, inverse: r.inverse!, ...ends }
  return {
    ...named,
    summary: r.description!,
    ...(meta.refines && { refines: meta.refines }),
    aligns: meta.aligns,
  }
})

/**
 * The families of aspects, read from the pack's `AspectCategory` enum.
 *
 * @experimental
 */
export const ASPECT_CATEGORIES: AspectCategory[] = values('AspectCategory').map(({ v, meta }) => ({
  id: v.value,
  label: meta.label as string,
  summary: v.description!,
  on: meta.on as string[],
  examples: meta.examples as string,
  ...(meta.existing !== undefined && { existing: meta.existing as string[] }),
  aligns: meta.aligns as Alignment[],
}))

/**
 * The kinds of evidence, read from the pack's `EvidenceKind` enum.
 *
 * @experimental
 */
export const EVIDENCE: EvidenceKindDef[] = values('EvidenceKind').map(({ v, meta }) => ({
  id: v.value,
  label: meta.label as string,
  summary: v.description!,
  examples: meta.examples as string,
  status: meta.status as EvidenceKindDef['status'],
}))

/**
 * The identity schemes, each with an example id. Not every layer has one yet.
 *
 * @experimental
 */
export const IDS: IdScheme[] = [
  {
    layer: 'package',
    scheme: 'purl without version or percent-encoding: the name as the manifest gives it',
    example: 'pkg:npm/@osdlc/system-model',
    std: 'purl',
  },
  {
    layer: 'code',
    scheme: 'SCIP-style descriptor under the package id',
    example: 'pkg:npm/@osdlc/system-model src/project.ts/createProject().',
    std: 'scip',
  },
  {
    layer: 'data',
    scheme: 'OpenLineage dataset name, plus #column',
    example: 'postgres://orders-db:5432/orders.public.order#status',
    std: 'openlineage',
  },
  {
    layer: 'service',
    scheme: 'OTel service name; interface keys scoped by service',
    example: 'svc:checkout; http:checkout POST /orders/{id}; grpc:orders.v1.Orders/Create',
    std: 'otel',
  },
  {
    layer: 'deployment',
    scheme: 'Platform-native id; images by digest',
    example: 'k8s:prod/apps/Deployment/checkout; oci:sha256:…',
    std: 'otel',
  },
  {
    layer: 'infra',
    scheme: 'Cloud-native id',
    example: 'arn:aws:rds:eu-west-1:123456789012:db:orders',
    std: 'cartography',
  },
  { layer: 'authored', scheme: 'A prefix for the kind, then the entity id', example: 'cap:C-0002' },
]

/**
 * The external standards the registry aligns to.
 *
 * @experimental
 */
export const STANDARDS: Standard[] = [
  {
    id: 'archimate',
    name: 'ArchiMate',
    version: '3.2 (ArchiMate 4 published April 2026)',
    steward: 'The Open Group',
    licence:
      'Spec text and XSDs all rights reserved. Element names and the exchange format may be implemented freely; using the ArchiMate name in a product needs written permission',
    url: 'https://www.opengroup.org/archimate-forum/archimate-overview',
    covers:
      'Upper vocabulary: strategy, business, motivation, application and technology elements and their relationships. Export target via the 3.1 Model Exchange File Format',
    unmapped: [
      'Resource',
      'Course of Action',
      'Value',
      'Interaction and Collaboration elements',
      'Business Interface',
      'Business Event',
      'Contract',
      'Representation',
      'Physical elements (Equipment, Facility, Distribution Network, Material)',
      'Path',
      'Device',
      'Implementation Event',
    ],
  },
  {
    id: 'iso42010',
    name: 'ISO/IEC/IEEE 42010',
    version: '2022',
    steward: 'ISO / IEC / IEEE',
    licence: 'Paid standard',
    url: 'https://www.iso.org/standard/74393.html',
    covers: 'Concepts: stakeholder, concern, viewpoint, view, correspondence',
  },
  {
    id: 'arc42',
    name: 'arc42',
    version: '8',
    steward: 'arc42 project',
    licence: 'CC BY-SA 4.0',
    url: 'https://arc42.org/',
    covers: 'Architecture documentation sections',
  },
  {
    id: 'c4',
    name: 'C4 model',
    version: '—',
    steward: 'Simon Brown',
    licence: 'CC BY 4.0',
    url: 'https://c4model.com/',
    covers: 'Levels of abstraction: context, container, component, code',
  },
  {
    id: 'openlineage',
    name: 'OpenLineage',
    version: '1.x',
    steward: 'LF AI & Data',
    licence: 'Apache-2.0',
    url: 'https://openlineage.io/docs/spec/naming',
    covers: 'Dataset naming and column-level lineage',
  },
  {
    id: 'openmetadata',
    name: 'OpenMetadata',
    version: '1.x',
    steward: 'OpenMetadata project',
    licence: 'Apache-2.0',
    url: 'https://docs.open-metadata.org/',
    covers: 'Database, schema, table and column entities',
  },
  {
    id: 'otel',
    name: 'OpenTelemetry semantic conventions',
    version: '1.3x',
    steward: 'CNCF',
    licence: 'Apache-2.0',
    url: 'https://opentelemetry.io/docs/specs/semconv/',
    covers: 'Runtime join keys: service, db, messaging, k8s, cloud, container, faas',
  },
  {
    id: 'scip',
    name: 'SCIP',
    version: '0.x',
    steward: 'scip-code',
    licence: 'Apache-2.0',
    url: 'https://github.com/scip-code/scip',
    covers: 'Code index format and symbol grammar',
  },
  {
    id: 'kythe',
    name: 'Kythe',
    version: '—',
    steward: 'Google',
    licence: 'Apache-2.0',
    url: 'https://kythe.io/',
    covers: 'Cross-reference graph schema',
  },
  {
    id: 'purl',
    name: 'Package URL (purl)',
    version: 'ECMA-427',
    steward: 'Ecma TC54',
    licence: 'Open specification',
    url: 'https://github.com/package-url/purl-spec',
    covers: 'Package identity across ecosystems',
  },
  {
    id: 'cyclonedx',
    name: 'CycloneDX',
    version: '1.7',
    steward: 'OWASP / Ecma TC54',
    licence: 'Apache-2.0',
    url: 'https://cyclonedx.org/specification/overview/',
    covers: 'Components, services, dependencies, evidence techniques',
  },
  {
    id: 'spdx',
    name: 'SPDX',
    version: '3.0',
    steward: 'Linux Foundation (ISO/IEC 5962 for 2.2)',
    licence: 'Community Specification License 1.0',
    url: 'https://spdx.github.io/spdx-spec/v3.0.1/',
    covers: 'Packages, files, relationships and licences in a software bill of materials',
  },
  {
    id: 'tosca',
    name: 'TOSCA',
    version: '2.0',
    steward: 'OASIS',
    licence: 'OASIS IPR policy',
    url: 'https://docs.oasis-open.org/tosca/TOSCA/v2.0/TOSCA-v2.0.html',
    covers: 'Topology node types and single-parent derived_from refinement',
  },
  {
    id: 'cartography',
    name: 'Cartography',
    version: '—',
    steward: 'CNCF (sandbox)',
    licence: 'Apache-2.0',
    url: 'https://github.com/cartography-cncf/cartography',
    covers: 'Cross-provider infrastructure ontology labels',
  },
  {
    id: 'backstage',
    name: 'Backstage software catalog',
    version: '—',
    steward: 'CNCF',
    licence: 'Apache-2.0',
    url: 'https://backstage.io/docs/features/software-catalog/descriptor-format/',
    covers: 'Component, API, System, Resource, ownership and provides/consumes relations',
  },
  {
    id: 'asyncapi',
    name: 'AsyncAPI',
    version: '3.0',
    steward: 'Linux Foundation',
    licence: 'Apache-2.0',
    url: 'https://www.asyncapi.com/docs/reference/specification/v3.0.0',
    covers: 'Channels and send/receive operations',
  },
  {
    id: 'pact',
    name: 'Pact',
    version: '—',
    steward: 'Pact Foundation',
    licence: 'MIT',
    url: 'https://docs.pact.io/',
    covers: 'Consumer-driven contracts',
  },
  {
    id: 'openslo',
    name: 'OpenSLO',
    version: 'v1',
    steward: 'OpenSLO project',
    licence: 'Apache-2.0',
    url: 'https://github.com/OpenSLO/OpenSLO',
    covers: 'SLOs, indicators and alert policies',
  },
  {
    id: 'focus',
    name: 'FinOps FOCUS',
    version: '1.x',
    steward: 'FinOps Foundation',
    licence: 'CC BY 4.0',
    url: 'https://focus.finops.org/',
    covers: 'Cost and usage data',
  },
]
