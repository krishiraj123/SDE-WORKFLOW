const META_KEYWORDS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "default",
  "examples",
]);

const VALIDATION_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "enum",
  "const",
  "items",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "pattern",
  "format",
]);

const ALLOWED_TYPES = new Set([
  "object",
  "array",
  "string",
  "integer",
  "number",
  "boolean",
  "null",
]);

const ALLOWED_FORMATS = new Set(["date-time", "uri", "repo-path"]);

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getJsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "non-finite-number";
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function matchesType(actualType, expectedType) {
  if (actualType === expectedType) return true;
  if (expectedType === "number" && actualType === "integer") return true;
  return false;
}

export function isValidDateTime(value) {
  if (typeof value !== "string") return false;
  const match = RFC3339_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7] !== undefined) {
    const tzHour = Number(match[7]);
    const tzMin = Number(match[8]);
    if (tzHour > 23 || tzMin > 59) return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

export function isValidUri(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol.length > 1;
  } catch {
    return false;
  }
}

export function isSafeRepoPath(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/")) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  const segments = value.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return false;
  }
  return true;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function checkSchemaNode(schema, path, errors) {
  if (!isPlainObject(schema)) {
    errors.push({ path, message: "Schema node must be a JSON object." });
    return;
  }

  for (const key of Object.keys(schema)) {
    if (!META_KEYWORDS.has(key) && !VALIDATION_KEYWORDS.has(key)) {
      errors.push({
        path: `${path}.${key}`,
        message: `Unsupported schema keyword "${key}".`,
      });
    }
  }

  if ("type" in schema) {
    const t = schema.type;
    if (typeof t === "string") {
      if (!ALLOWED_TYPES.has(t)) {
        errors.push({ path: `${path}.type`, message: `Invalid type "${t}".` });
      }
    } else if (Array.isArray(t) && t.length > 0) {
      for (const item of t) {
        if (typeof item !== "string" || !ALLOWED_TYPES.has(item)) {
          errors.push({
            path: `${path}.type`,
            message: `Invalid type entry "${String(item)}".`,
          });
        }
      }
    } else {
      errors.push({
        path: `${path}.type`,
        message: '"type" must be a type string or non-empty array of type strings.',
      });
    }
  }

  if ("properties" in schema) {
    if (!isPlainObject(schema.properties)) {
      errors.push({
        path: `${path}.properties`,
        message: '"properties" must be an object.',
      });
    } else {
      for (const [prop, sub] of Object.entries(schema.properties)) {
        checkSchemaNode(sub, `${path}.properties.${prop}`, errors);
      }
    }
  }

  if ("required" in schema) {
    if (
      !Array.isArray(schema.required) ||
      schema.required.some((r) => typeof r !== "string" || r.length === 0)
    ) {
      errors.push({
        path: `${path}.required`,
        message: '"required" must be an array of non-empty strings.',
      });
    }
  }

  if ("additionalProperties" in schema) {
    const ap = schema.additionalProperties;
    if (typeof ap !== "boolean") {
      checkSchemaNode(ap, `${path}.additionalProperties`, errors);
    }
  }

  if ("enum" in schema) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      errors.push({
        path: `${path}.enum`,
        message: '"enum" must be a non-empty array.',
      });
    }
  }

  if ("items" in schema) {
    checkSchemaNode(schema.items, `${path}.items`, errors);
  }

  for (const kw of ["minItems", "maxItems", "minLength", "maxLength"]) {
    if (kw in schema && (!Number.isInteger(schema[kw]) || schema[kw] < 0)) {
      errors.push({
        path: `${path}.${kw}`,
        message: `"${kw}" must be a non-negative integer.`,
      });
    }
  }

  for (const kw of ["minimum", "maximum"]) {
    if (kw in schema && (typeof schema[kw] !== "number" || !Number.isFinite(schema[kw]))) {
      errors.push({
        path: `${path}.${kw}`,
        message: `"${kw}" must be a finite number.`,
      });
    }
  }

  if ("pattern" in schema) {
    if (typeof schema.pattern !== "string") {
      errors.push({
        path: `${path}.pattern`,
        message: '"pattern" must be a string.',
      });
    } else {
      try {
        new RegExp(schema.pattern);
      } catch (err) {
        errors.push({
          path: `${path}.pattern`,
          message: `Invalid regex pattern: ${err.message}`,
        });
      }
    }
  }

  if ("format" in schema) {
    if (typeof schema.format !== "string" || !ALLOWED_FORMATS.has(schema.format)) {
      errors.push({
        path: `${path}.format`,
        message: `Unsupported format "${String(schema.format)}". Allowed: ${[...ALLOWED_FORMATS].join(", ")}.`,
      });
    }
  }
}

export function validateSchema(schema, rootLabel = "$") {
  const errors = [];
  checkSchemaNode(schema, rootLabel, errors);
  return { ok: errors.length === 0, errors };
}

function checkValue(schema, value, path, errors) {
  if ("const" in schema && !deepEqual(value, schema.const)) {
    errors.push({
      path,
      message: `Expected constant ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}.`,
    });
    return;
  }

  if ("enum" in schema && !schema.enum.some((entry) => deepEqual(entry, value))) {
    errors.push({
      path,
      message: `Value ${JSON.stringify(value)} is not in enum [${schema.enum.map((e) => JSON.stringify(e)).join(", ")}].`,
    });
    return;
  }

  const actualType = getJsonType(value);
  if ("type" in schema) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => matchesType(actualType, t))) {
      errors.push({
        path,
        message: `Expected type ${allowed.join("|")}, got ${actualType}.`,
      });
      return;
    }
  }

  if (actualType === "string") {
    if ("minLength" in schema && value.length < schema.minLength) {
      errors.push({
        path,
        message: `String length ${value.length} is less than minLength ${schema.minLength}.`,
      });
    }
    if ("maxLength" in schema && value.length > schema.maxLength) {
      errors.push({
        path,
        message: `String length ${value.length} exceeds maxLength ${schema.maxLength}.`,
      });
    }
    if ("pattern" in schema && !new RegExp(schema.pattern).test(value)) {
      errors.push({
        path,
        message: `String "${value}" does not match pattern /${schema.pattern}/.`,
      });
    }
    if ("format" in schema) {
      if (schema.format === "date-time" && !isValidDateTime(value)) {
        errors.push({
          path,
          message: `String "${value}" is not a valid RFC 3339 date-time.`,
        });
      } else if (schema.format === "uri" && !isValidUri(value)) {
        errors.push({
          path,
          message: `String "${value}" is not a valid URI.`,
        });
      } else if (schema.format === "repo-path" && !isSafeRepoPath(value)) {
        errors.push({
          path,
          message: `String "${value}" is not a safe relative POSIX repo path.`,
        });
      }
    }
  }

  if (actualType === "number" || actualType === "integer") {
    if ("minimum" in schema && value < schema.minimum) {
      errors.push({
        path,
        message: `Number ${value} is less than minimum ${schema.minimum}.`,
      });
    }
    if ("maximum" in schema && value > schema.maximum) {
      errors.push({
        path,
        message: `Number ${value} exceeds maximum ${schema.maximum}.`,
      });
    }
  }

  if (actualType === "array") {
    if ("minItems" in schema && value.length < schema.minItems) {
      errors.push({
        path,
        message: `Array length ${value.length} is less than minItems ${schema.minItems}.`,
      });
    }
    if ("maxItems" in schema && value.length > schema.maxItems) {
      errors.push({
        path,
        message: `Array length ${value.length} exceeds maxItems ${schema.maxItems}.`,
      });
    }
    if ("items" in schema) {
      for (let i = 0; i < value.length; i += 1) {
        checkValue(schema.items, value[i], `${path}[${i}]`, errors);
      }
    }
  }

  if (actualType === "object") {
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req)) {
          errors.push({
            path: `${path}.${req}`,
            message: `Missing required property "${req}".`,
          });
        }
      }
    }

    for (const [key, propVal] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        checkValue(props[key], propVal, `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({
          path: `${path}.${key}`,
          message: `Unknown property "${key}" (additionalProperties is false).`,
        });
      } else if (isPlainObject(schema.additionalProperties)) {
        checkValue(schema.additionalProperties, propVal, `${path}.${key}`, errors);
      }
    }
  }
}

export function validate(schema, data, { rootLabel = "$", checkSchema = true } = {}) {
  const errors = [];
  if (checkSchema) {
    const schemaCheck = validateSchema(schema, "schema");
    if (!schemaCheck.ok) {
      return schemaCheck;
    }
  }
  checkValue(schema, data, rootLabel, errors);
  return { ok: errors.length === 0, errors };
}

export function formatErrors(errors) {
  return errors.map((e) => `  - ${e.path}: ${e.message}`).join("\n");
}
