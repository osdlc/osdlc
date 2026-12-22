// A made-up document, a recipe, and its JSON Schema, for the schema form's tests and stories. It
// copies the shapes of Automator's job schema: a draft-7 root that is a `$ref` into `definitions`,
// unions as `anyOf`, a tag held as a `const`, `patternProperties` `{ "^x-": {} }` on every object
// with `properties`, and the four unions with no tag. Every kind of node is here at least once.
// `proof` is an object with no required key and a `default`, and the document does not have it.
import type { DsSchema } from '../../app/utils/schemaForm'

const xKeys = { '^x-': {} }

export const schemaFormSampleSchema: DsSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $ref: '#/definitions/Recipe',
  definitions: {
    Recipe: {
      type: 'object',
      properties: {
        format: { type: 'string', const: 'recipe/1' },
        name: { type: 'string', title: 'Dish' },
        servings: { type: 'integer', minimum: 1 },
        vegetarian: { type: 'boolean' },
        course: { $ref: '#/definitions/Course' },
        cuisine: { $ref: '#/definitions/Cuisine' },
        created: { $ref: '#/definitions/Timestamp', description: 'When the recipe was written.' },
        serve: { $ref: '#/definitions/Serve' },
        labels: { $ref: '#/definitions/Labels' },
        extras: { type: 'object', description: 'Anything a cook adds.' },
        yield: { type: ['string', 'integer'], description: 'A count, or words such as "a loaf".' },
        heat: { $ref: '#/definitions/Heat' },
        if_missing: { $ref: '#/definitions/IfMissing' },
        ingredients: { type: 'array', items: { $ref: '#/definitions/Ingredient' } },
        steps: { type: 'array', items: { $ref: '#/definitions/Step' } },
        notes: { $ref: '#/definitions/Json' },
        proof: { $ref: '#/definitions/Proof' },
      },
      required: ['format', 'name', 'servings', 'course', 'ingredients', 'steps'],
      additionalProperties: false,
      patternProperties: xKeys,
    },
    Course: { type: 'string', enum: ['starter', 'main', 'dessert'] },
    // An open set: the plain string comes first, as in the job schema's `CapabilityId`.
    Cuisine: {
      anyOf: [{ type: 'string' }, { type: 'string', enum: ['french', 'italian', 'thai'] }],
      description: 'Open set; these are the known ones.',
    },
    Timestamp: { type: 'string', format: 'date-time' },
    // A string or an object, as a once schedule's `at`.
    Serve: {
      anyOf: [
        { $ref: '#/definitions/Timestamp' },
        {
          type: 'object',
          properties: {
            date: { type: 'string' },
            time: { type: 'string' },
            time_zone: { type: 'string' },
          },
          required: ['date', 'time', 'time_zone'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
      ],
    },
    Labels: { type: 'object', additionalProperties: { type: 'string' } },
    // A union tagged by `type`.
    Heat: {
      anyOf: [
        {
          type: 'object',
          properties: {
            type: { type: 'string', const: 'oven' },
            temperature: { type: 'number' },
          },
          required: ['type', 'temperature'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
        {
          type: 'object',
          properties: {
            type: { type: 'string', const: 'stove' },
            level: { type: 'string', enum: ['low', 'medium', 'high'] },
          },
          required: ['type'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
      ],
    },
    // A union tagged by `action`, as the job schema's `IfUnsupported`.
    IfMissing: {
      anyOf: [
        {
          type: 'object',
          properties: { action: { type: 'string', const: 'stop' } },
          required: ['action'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
        {
          type: 'object',
          properties: {
            action: { type: 'string', const: 'substitute' },
            use: { $ref: '#/definitions/Json' },
          },
          required: ['action', 'use'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
      ],
    },
    Ingredient: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        amount: { type: 'number' },
        source: { $ref: '#/definitions/Source' },
      },
      required: ['name'],
      additionalProperties: false,
      patternProperties: xKeys,
    },
    // A string, or an object told by its one required key, as the job schema's `EnvValue`.
    Source: {
      anyOf: [
        { type: 'string' },
        {
          type: 'object',
          properties: { shop: { type: 'string' } },
          required: ['shop'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
        {
          type: 'object',
          properties: { garden: { type: 'string' } },
          required: ['garden'],
          additionalProperties: false,
          patternProperties: xKeys,
        },
      ],
    },
    // A step holds steps: a `$ref` that points at itself through a list.
    Step: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        minutes: { type: 'integer' },
        days: { $ref: '#/definitions/Days' },
        substeps: { type: 'array', items: { $ref: '#/definitions/Step' } },
      },
      required: ['text'],
      additionalProperties: false,
      patternProperties: xKeys,
    },
    // A list, or one of two words, as a calendar rule's `days`.
    Days: {
      anyOf: [
        { type: 'array', items: { $ref: '#/definitions/Weekday' } },
        { type: 'string', const: 'weekdays' },
        { type: 'string', const: 'weekends' },
      ],
    },
    Weekday: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
    Json: { description: 'Any JSON value.' },
    // An object with no required key, as a job's retry policy: every field may be absent.
    Proof: {
      type: 'object',
      description: 'The last rise before baking.',
      properties: {
        minutes: { type: 'number', default: 45, description: 'How long the dough rises.' },
        warm: { type: 'boolean' },
        cover: { type: 'string' },
      },
      additionalProperties: false,
      patternProperties: xKeys,
    },
  },
}

export const schemaFormSampleDocument = {
  format: 'recipe/1',
  name: 'Bread',
  servings: 8,
  vegetarian: true,
  course: 'main',
  cuisine: 'french',
  created: '2026-11-02T14:00:00Z',
  serve: { date: '2026-11-03', time: '08:00', time_zone: 'Europe/Paris' },
  labels: { season: 'winter', 'oven/rack': 'middle' },
  extras: { crust: 'dark', scores: [3, 4] },
  yield: 'a loaf',
  heat: { type: 'oven', temperature: 230 },
  if_missing: { action: 'substitute', use: { flour: 'spelt' } },
  ingredients: [
    { name: 'flour', amount: 500, source: { shop: 'mill' } },
    { name: 'water', amount: 350, source: 'tap' },
    { name: 'salt', amount: 10, source: { garden: 'none' } },
  ],
  steps: [
    { text: 'Mix', minutes: 10 },
    {
      text: 'Rise',
      days: 'weekends',
      substeps: [{ text: 'Fold', days: ['sat', 'sun'], 'x-tip': 'wet hands' }],
    },
    { text: 'Bake', minutes: 40 },
  ],
  notes: { from: 'a friend', tried: true },
  'x-source~page': 12,
}
