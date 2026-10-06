import { describe, expect, it } from 'vitest'

import { parseRpcUrlList, resolveRpcUrlList } from './parseRpcUrlList.js'

const QUIKNODE =
  'https://chaotic-late-leaf.robinhood-testnet.quiknode.pro/abc/'
const PUBLIC = 'https://rpc.testnet.chain.robinhood.com'
const CHAINSTACK = 'https://robinhood-testnet.core.chainstack.com/key'

describe('parseRpcUrlList', () => {
  it('splits commas and trims', () => {
    expect(parseRpcUrlList(' https://a.example ,https://b.example, ')).toEqual([
      'https://a.example',
      'https://b.example',
    ])
  })

  it('dedupes', () => {
    expect(parseRpcUrlList('https://a.example,https://a.example')).toEqual([
      'https://a.example',
    ])
  })

  it('keeps comma order including QuickNode first', () => {
    expect(parseRpcUrlList(`${QUIKNODE},${CHAINSTACK},${PUBLIC}`)).toEqual([
      QUIKNODE,
      CHAINSTACK,
      PUBLIC,
    ])
  })
})

describe('resolveRpcUrlList', () => {
  it('uses list order when set and appends missing legacy', () => {
    expect(
      resolveRpcUrlList({
        listRaw: 'https://a.example,https://b.example',
        legacySingleRaw: 'https://legacy.example',
      }),
    ).toEqual([
      'https://a.example',
      'https://b.example',
      'https://legacy.example',
    ])
  })

  it('does not let legacy singular steal list priority', () => {
    expect(
      resolveRpcUrlList({
        listRaw:
          'https://priority.example,https://rpc.mainnet.chain.robinhood.com',
        legacySingleRaw: 'https://rpc.mainnet.chain.robinhood.com',
      }),
    ).toEqual([
      'https://priority.example',
      'https://rpc.mainnet.chain.robinhood.com',
    ])
  })

  it('falls back to legacy single when list empty', () => {
    expect(
      resolveRpcUrlList({
        listRaw: '',
        legacySingleRaw: 'https://legacy.example',
      }),
    ).toEqual(['https://legacy.example'])
  })

  it('does not prepend legacy when already in list', () => {
    expect(
      resolveRpcUrlList({
        listRaw: 'https://legacy.example,https://b.example',
        legacySingleRaw: 'https://legacy.example',
      }),
    ).toEqual(['https://legacy.example', 'https://b.example'])
  })

  it('appends extras after dedupe', () => {
    expect(
      resolveRpcUrlList({
        listRaw: 'https://a.example',
        extras: ['https://a.example', 'https://public.example'],
      }),
    ).toEqual(['https://a.example', 'https://public.example'])
  })

  it('keeps QuickNode first when it is first in the env list', () => {
    expect(
      resolveRpcUrlList({
        listRaw: `${QUIKNODE},${CHAINSTACK},${PUBLIC}`,
      }),
    ).toEqual([QUIKNODE, CHAINSTACK, PUBLIC])
  })
})
