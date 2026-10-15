import type { TSchema } from 'typebox'

/**
 * Lightweight coercion — only applies Type.Decode transforms (Date, BigInt)
 * without TypeBox's full clean → convert → default → check → decode → clone pipeline.
 */
export type CoercionNode =
  | { type: 'transform'; fn: (v: unknown) => unknown }
  | { type: 'object'; properties: Record<string, CoercionNode> }
  | { type: 'array'; items: CoercionNode }

export function buildCoercionTree(schema: TSchema): CoercionNode | null {
  if ('~codec' in schema && schema['~codec']) {
    const codec = schema['~codec'] as { decode: (v: unknown) => unknown }
    return { type: 'transform', fn: codec.decode }
  }

  if ('properties' in schema && schema.properties) {
    const properties: Record<string, CoercionNode> = {}
    let hasCoercion = false
    for (const [key, propSchema] of Object.entries(schema.properties as Record<string, TSchema>)) {
      const node = buildCoercionTree(propSchema)
      if (node) {
        properties[key] = node
        hasCoercion = true
      }
    }
    return hasCoercion ? { type: 'object', properties } : null
  }

  if ('items' in schema && schema.items) {
    const items = buildCoercionTree(schema.items as TSchema)
    return items ? { type: 'array', items } : null
  }

  // Do not coerce across union branches: applying the first member's transform
  // to every branch corrupts non-matching values (e.g. string | Date). Codecs
  // that wrap a union (Type.Decode(Type.Union(...), fn)) already short-circuit
  // via `~codec` above.
  if ('anyOf' in schema && Array.isArray(schema.anyOf)) {
    return null
  }

  return null
}

export function applyCoercion(data: unknown, node: CoercionNode): unknown {
  if (data == null) return data

  switch (node.type) {
    case 'transform':
      return node.fn(data)
    case 'object': {
      const obj = data as Record<string, unknown>
      for (const key in node.properties) {
        const child = node.properties[key]
        if (child && obj[key] != null) {
          obj[key] = applyCoercion(obj[key], child)
        }
      }
      return obj
    }
    case 'array': {
      const arr = data as unknown[]
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] != null) {
          arr[i] = applyCoercion(arr[i], node.items)
        }
      }
      return arr
    }
  }
}
