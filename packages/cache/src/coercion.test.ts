import { Type } from 'typebox'
import { describe, expect, it } from 'vitest'
import { applyCoercion, buildCoercionTree } from './coercion.js'

describe('buildCoercionTree', () => {
  it('builds transforms for Type.Decode codecs', () => {
    const CoerceDate = () =>
      Type.Decode(Type.Union([Type.String(), Type.Number()]), (v) => new Date(v))
    const schema = Type.Object({ createdAt: CoerceDate() })
    const tree = buildCoercionTree(schema)
    expect(tree?.type).toBe('object')
    if (tree?.type !== 'object') return

    const created = { createdAt: '2024-01-01T00:00:00.000Z' }
    applyCoercion(created, tree)
    expect(created.createdAt).toBeInstanceOf(Date)
  })

  it('does not apply a union member codec to the whole anyOf', () => {
    const CoerceDate = () =>
      Type.Decode(Type.Union([Type.String(), Type.Number()]), (v) => new Date(v))
    // Plain string | Date-codec union — must not coerce strings via the Date branch.
    const schema = Type.Union([Type.String(), CoerceDate()])
    expect(buildCoercionTree(schema)).toBeNull()
  })
})
