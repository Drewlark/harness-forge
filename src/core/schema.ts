/**
 * Minimal, dependency-free JSON Schema builder + validator.
 *
 * Covers the subset models actually use for tool inputs. Validation errors are
 * phrased for the model ("input.path: expected string, got number") because
 * they are returned as tool errors so the agent can self-correct.
 */
import type { JsonSchema } from './types.ts';

type Opts = { description?: string; default?: unknown };

const OPTIONAL = Symbol('optional');
type Optional = JsonSchema & { [OPTIONAL]?: true };

export const s = {
  string: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'string', ...(description ? { description } : {}), ...extra }),
  number: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'number', ...(description ? { description } : {}), ...extra }),
  integer: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'integer', ...(description ? { description } : {}), ...extra }),
  boolean: (description?: string): JsonSchema => ({ type: 'boolean', ...(description ? { description } : {}) }),
  enum: <T extends string>(values: readonly T[], description?: string): JsonSchema => ({
    type: 'string',
    enum: [...values],
    ...(description ? { description } : {}),
  }),
  array: (items: JsonSchema, description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({
    type: 'array',
    items,
    ...(description ? { description } : {}),
    ...extra,
  }),
  /** Mark a property optional (fields are required by default in s.object). */
  optional: (schema: JsonSchema): JsonSchema => {
    const o: Optional = { ...schema };
    o[OPTIONAL] = true;
    return o;
  },
  object: (props: Record<string, JsonSchema>, opts: Opts & { additionalProperties?: boolean } = {}): JsonSchema => {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(props)) {
      const isOptional = (v as Optional)[OPTIONAL] === true;
      const clean: JsonSchema = { ...v };
      delete (clean as Optional)[OPTIONAL];
      properties[k] = clean;
      if (!isOptional) required.push(k);
    }
    return {
      type: 'object',
      properties,
      required,
      additionalProperties: opts.additionalProperties ?? false,
      ...(opts.description ? { description: opts.description } : {}),
    };
  },
  any: (description?: string): JsonSchema => ({ ...(description ? { description } : {}) }),
};

export interface ValidationIssue {
  path: string;
  message: string;
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number' && Number.isInteger(v)) return 'integer';
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === 'number') return actual === 'number' || actual === 'integer';
  return actual === t;
}

export function validate(schema: JsonSchema, value: unknown, path = 'input'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const push = (message: string, p = path) => issues.push({ path: p, message });

  if (schema.anyOf || schema.oneOf) {
    const branches = (schema.anyOf ?? schema.oneOf)!;
    const ok = branches.some((b) => validate(b, value, path).length === 0);
    if (!ok) push(`does not match any allowed shape`);
    return issues;
  }

  if (schema.const !== undefined && value !== schema.const) push(`expected constant ${JSON.stringify(schema.const)}`);

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      push(`expected ${types.join(' | ')}, got ${typeOf(value)}`);
      return issues;
    }
  }

  if (schema.enum && !schema.enum.some((e) => e === value)) {
    push(`expected one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${JSON.stringify(value)}`);
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) push(`must have length >= ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) push(`must have length <= ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) push(`must match /${schema.pattern}/`);
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) push(`must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) push(`must be <= ${schema.maximum}`);
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) push(`must have >= ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) push(`must have <= ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, i) => issues.push(...validate(schema.items!, item, `${path}[${i}]`)));
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const req of schema.required ?? []) {
      if (obj[req] === undefined) push(`missing required property "${req}"`, `${path}.${req}`);
    }
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) issues.push(...validate(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) push(`unexpected property "${k}"`, `${path}.${k}`);
      else if (typeof schema.additionalProperties === 'object') issues.push(...validate(schema.additionalProperties, v, `${path}.${k}`));
    }
  }

  return issues;
}

export function formatIssues(issues: ValidationIssue[]): string {
  return issues.map((i) => `${i.path}: ${i.message}`).join('\n');
}

/** Apply `default` values from the schema to a shallow object input. */
export function applyDefaults<T>(schema: JsonSchema, value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !schema.properties) return value;
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const [k, v] of Object.entries(schema.properties)) {
    if (out[k] === undefined && v.default !== undefined) out[k] = v.default;
  }
  return out as T;
}

/** Best-effort extraction of a JSON value from model text (fenced or bare). */
export function extractJson(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1] : text;
  try {
    return JSON.parse(candidate.trim());
  } catch {
    const start = candidate.search(/[[{]/);
    if (start < 0) throw new Error('no JSON found');
    const open = candidate[start];
    const close = open === '{' ? '}' : ']';
    const end = candidate.lastIndexOf(close);
    return JSON.parse(candidate.slice(start, end + 1));
  }
}
