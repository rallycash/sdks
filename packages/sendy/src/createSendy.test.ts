import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createSendy } from './createSendy.js'
import { SendyConfigError, SendyNotImplementedError } from './errors.js'

const srcDir = dirname(fileURLToPath(import.meta.url))

describe('createSendy', () => {
  it('requires injected evm or solana config', () => {
    expect(() => createSendy({})).toThrow(SendyConfigError)
  })

  it('returns quote and send that are not implemented yet', async () => {
    const sendy = createSendy({
      evm: { chainId: 1, rpcUrl: 'https://example.invalid' },
    })

    await expect(
      sendy.quote({ tokenIn: '0x1', tokenOut: '0x2', amountIn: 1n }),
    ).rejects.toBeInstanceOf(SendyNotImplementedError)
    await expect(
      sendy.send({
        tokenIn: '0x1',
        tokenOut: '0x2',
        amountIn: 1n,
        minAmountOut: 1n,
      }),
    ).rejects.toBeInstanceOf(SendyNotImplementedError)
  })

  it('does not read process.env in src', () => {
    const files = ['createSendy.ts', 'errors.ts', 'index.ts', 'types.ts']
    for (const file of files) {
      const source = readFileSync(join(srcDir, file), 'utf8')
      expect(source).not.toMatch(/process\.env/)
    }
  })
})
