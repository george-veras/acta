// Minimal JSON Schema subset validator, zero dependencies.
//
// Supported keywords: type, enum, required, properties,
// additionalProperties (boolean), items, minItems, maxItems,
// minimum, maximum, minLength, maxLength. Anything outside the subset
// is ignored, and the subset is documented rather than implied: Acta
// v0 validates the shapes a coordination store actually carries.

export type Schema = Record<string, unknown>;

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  const actual = typeOf(value);
  if (type === "number") return actual === "number" || actual === "integer";
  return actual === type;
}

export function validate(value: unknown, schema: Schema, path = "$"): ValidationResult {
  const errors: string[] = [];

  if (schema.enum !== undefined) {
    const options = schema.enum as unknown[];
    if (!options.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
      errors.push(`${path}: expected one of ${JSON.stringify(options)}`);
      return { ok: false, errors };
    }
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (!types.some((type) => matchesType(value, type))) {
      errors.push(`${path}: expected type ${types.join("|")}, got ${typeOf(value)}`);
      return { ok: false, errors };
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: ${value} is below minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: ${value} is above maximum ${schema.maximum}`);
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: shorter than minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${path}: longer than maxLength ${schema.maxLength}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: fewer than minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${path}: more than maxItems ${schema.maxItems}`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => {
        const sub = validate(item, schema.items as Schema, `${path}[${index}]`);
        errors.push(...sub.errors);
      });
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (!(key in record)) errors.push(`${path}: missing required property "${key}"`);
      }
    }
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    for (const [key, subSchema] of Object.entries(properties)) {
      if (key in record) {
        const sub = validate(record[key], subSchema, `${path}.${key}`);
        errors.push(...sub.errors);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties)) errors.push(`${path}: unexpected property "${key}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

// Shallow payload matching, shared by deadline satisfaction and
// obligation deposits: every key of the declared subset must be
// present in the record's payload with a deeply equal value. No
// subset declared means any commit of the awaited transition
// counts. One copy, because two rules that almost agree about
// what closes a duty are worse than either rule alone.
export function payloadMatches(payload: unknown, subset?: Record<string, unknown>): boolean {
  if (!subset) return true;
  if (typeof payload !== "object" || payload === null) return false;
  const record = payload as Record<string, unknown>;
  return Object.entries(subset).every(
    ([key, value]) => JSON.stringify(record[key]) === JSON.stringify(value),
  );
}
