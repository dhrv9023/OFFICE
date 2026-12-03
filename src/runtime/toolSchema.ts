import type { ToolSchema } from './provider';

/*
 * Argument validation for every tool call (Phase 2.4), against the same schema
 * the model is shown. Strict: unknown properties, missing required ones, wrong
 * types and values outside an enum are all refused before any handler runs.
 * Handlers still check meaning (IDs exist, rules hold); this checks shape.
 */

/** Longest string any tool argument may be. */
export const MAX_ARGUMENT_TEXT = 8_000;
/** Longest list any tool argument may be. */
export const MAX_ARGUMENT_ITEMS = 50;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function check(schema: ToolSchema, value: unknown, path: string, problems: string[]): void {
  if (value === null) {
    if (!schema.nullable) problems.push(`${path} must not be null.`);
    return;
  }
  switch (schema.type) {
    case 'object': {
      if (!isRecord(value)) {
        problems.push(`${path} must be an object.`);
        return;
      }
      const properties = schema.properties ?? {};
      for (const key of Object.keys(value)) {
        if (!(key in properties)) problems.push(`${path}.${key} is not an argument of this tool.`);
      }
      for (const key of schema.required ?? []) {
        if (value[key] === undefined) problems.push(`${path}.${key} is required.`);
      }
      for (const [key, property] of Object.entries(properties)) {
        if (value[key] !== undefined) check(property, value[key], `${path}.${key}`, problems);
      }
      return;
    }
    case 'string':
      if (typeof value !== 'string') problems.push(`${path} must be text.`);
      else if (value.length > MAX_ARGUMENT_TEXT) problems.push(`${path} is too long.`);
      else if (schema.enum && !schema.enum.includes(value)) {
        problems.push(`${path} must be one of: ${schema.enum.join(', ')}.`);
      }
      return;
    case 'integer':
      if (!Number.isInteger(value)) problems.push(`${path} must be a whole number.`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        problems.push(`${path} must be a number.`);
      }
      return;
    case 'boolean':
      if (typeof value !== 'boolean') problems.push(`${path} must be true or false.`);
      return;
    case 'array':
      if (!Array.isArray(value)) {
        problems.push(`${path} must be a list.`);
        return;
      }
      if (value.length > MAX_ARGUMENT_ITEMS) problems.push(`${path} has too many items.`);
      if (schema.items) {
        const items = schema.items;
        (value as unknown[]).forEach((item, index) => {
          check(items, item, `${path}[${String(index)}]`, problems);
        });
      }
      return;
  }
}

/** Every problem with `args` for a tool taking `schema` (empty = acceptable). */
export function validateArguments(schema: ToolSchema, args: unknown): string[] {
  const problems: string[] = [];
  check(schema, args, 'arguments', problems);
  return problems;
}
