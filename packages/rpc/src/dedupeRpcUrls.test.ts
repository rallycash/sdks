import { describe, expect, it } from 'vitest'

import { dedupeRpcUrls } from './dedupeRpcUrls.js'

describe('dedupeRpcUrls', () => {
  it('strips empties and preserves first-seen order', () => {
    expect(
      dedupeRpcUrls(
        ' https://a.example ',
        '',
        null,
        'https://b.example',
        'https://a.example',
        undefined,
      ),
    ).toEqual(['https://a.example', 'https://b.example'])
  })

  it('returns empty when nothing usable', () => {
    expect(dedupeRpcUrls('', null, '  ')).toEqual([])
  })
})
