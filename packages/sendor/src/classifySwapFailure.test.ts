import { describe, expect, it, vi } from 'vitest'
import { landedSwapError } from './classifySwapFailure.js'
import { InsufficientBalance, OutOfGas, SlippageExceeded, TransactionReverted } from './errors.js'
import type { EvmTxReceipt, SvmTxReceipt } from './types.js'

const SIGNATURE =
  '54uuAnFNx38d9Kbs1wxQgdeireMzozdWDYQtjBzHE9q3XhTZUEfqrmXNr7iZUzRdUQqF8jDZJ31YhdLgCgYu6aSH'

function svmRevert(err: unknown, logMessages?: readonly string[]): SvmTxReceipt {
  return {
    chainType: 'svm',
    signature: SIGNATURE,
    chainId: 792703809,
    slot: 454072552,
    confirmationStatus: 'finalized',
    transaction: { meta: { err, ...(logMessages ? { logMessages } : {}) } },
  }
}

describe('landedSwapError Solana custom codes', () => {
  it('maps OKX min-return custom 6010 to SlippageExceeded', async () => {
    const error = await landedSwapError(svmRevert({ InstructionError: [5, { Custom: 6010 }] }))

    expect(SlippageExceeded.matchesError(error)).toBe(true)
    if (!SlippageExceeded.matchesError(error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(TransactionReverted.matchesError(error)).toBe(false)
    expect(error.reason).toBe('{"InstructionError":[5,{"Custom":6010}]}')
    expect(error.message).toBe('slippage exceeded: {"InstructionError":[5,{"Custom":6010}]}')
    expect(error.expectedMinAmountOut).toBeNull()
    expect(error.quotedAmountOut).toBeNull()
    expect(error.amountOut).toBeNull()
  })

  it('maps Arena custom 6001 to SlippageExceeded', async () => {
    const error = await landedSwapError(svmRevert({ InstructionError: [5, { Custom: 6001 }] }))

    expect(SlippageExceeded.matchesError(error)).toBe(true)
    if (!SlippageExceeded.matchesError(error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(error.reason).toBe('{"InstructionError":[5,{"Custom":6001}]}')
  })

  it('keeps an unrecognized Solana custom code as TransactionReverted', async () => {
    const error = await landedSwapError(svmRevert({ InstructionError: [5, { Custom: 42 }] }))

    expect(TransactionReverted.matchesError(error)).toBe(true)
    if (!TransactionReverted.matchesError(error)) {
      throw new Error('expected TransactionReverted')
    }
    expect(SlippageExceeded.matchesError(error)).toBe(false)
    expect(error.txHash).toBe(SIGNATURE)
    expect(error.reason).toBe('{"InstructionError":[5,{"Custom":42}]}')
    expect(error.message).toContain('reverted')
  })

  it('maps Raydium CLMM TooLittleOutputReceived 6018 to SlippageExceeded', async () => {
    const error = await landedSwapError(svmRevert({ InstructionError: [2, { Custom: 6018 }] }))

    expect(SlippageExceeded.matchesError(error)).toBe(true)
    if (!SlippageExceeded.matchesError(error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(error.reason).toBe('{"InstructionError":[2,{"Custom":6018}]}')
  })

  it('maps an Arena slippage log to SlippageExceeded', async () => {
    const error = await landedSwapError(
      svmRevert({ InstructionError: [1, { Custom: 42 }] }, [
        'Program log: AnchorError: slippage tolerance exceeded',
      ]),
    )

    expect(SlippageExceeded.matchesError(error)).toBe(true)
    if (!SlippageExceeded.matchesError(error)) {
      throw new Error('expected SlippageExceeded')
    }
    expect(error.reason).toContain('slippage')
  })

  it('maps insufficient funds and insufficient lamports logs to InsufficientBalance', async () => {
    const funds = await landedSwapError(
      svmRevert({ InstructionError: [0, 'Custom'] }, ['Transfer: insufficient funds']),
    )
    const lamports = await landedSwapError(
      svmRevert({ InstructionError: [0, 'Custom'] }, ['Transfer: insufficient lamports 1, need 2']),
    )

    expect(InsufficientBalance.matchesError(funds)).toBe(true)
    expect(InsufficientBalance.matchesError(lamports)).toBe(true)
    if (!InsufficientBalance.matchesError(funds) || !InsufficientBalance.matchesError(lamports)) {
      throw new Error('expected InsufficientBalance')
    }
    expect(funds.reason).toBe('Transfer: insufficient funds')
    expect(lamports.reason).toContain('insufficient lamports')
  })

  it('maps a Solana InsufficientFunds instruction error to InsufficientBalance', async () => {
    const error = await landedSwapError(svmRevert({ InstructionError: [0, 'InsufficientFunds'] }))

    expect(InsufficientBalance.matchesError(error)).toBe(true)
  })
})

function evmRevert(overrides?: Partial<EvmTxReceipt>): EvmTxReceipt {
  return {
    chainType: 'evm',
    hash: '0xabc',
    chainId: 8453,
    status: 'reverted',
    blockNumber: 10n,
    gasUsed: 21_000n,
    logs: [],
    ...overrides,
  }
}

function encodeErrorString(message: string): string {
  const selector = '08c379a0'
  const offset = `${'0'.repeat(62)}20`
  const length = message.length.toString(16).padStart(64, '0')
  const bytes = Array.from(message, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join(
    '',
  )
  const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64, '0')
  return `0x${selector}${offset}${length}${padded}`
}

describe('landedSwapError EVM reverts', () => {
  it('maps a 0x TooMuchSlippage selector to SlippageExceeded before out of gas', async () => {
    const error = await landedSwapError(
      evmRevert({
        revertReason: '0x97a6f3b9000000000000000000000000000000000000000000000000',
        gasUsed: 100n,
        gasLimit: 100n,
      }),
    )

    expect(SlippageExceeded.matchesError(error)).toBe(true)
    if (!SlippageExceeded.matchesError(error)) throw new Error('expected SlippageExceeded')
    expect(error.reason).toContain('0x97a6f3b9')
  })

  it('maps a Universal Router V3TooLittleReceived selector to SlippageExceeded', async () => {
    const error = await landedSwapError(evmRevert({ revertReason: '0x39d35496' }))

    expect(SlippageExceeded.matchesError(error)).toBe(true)
  })

  it('keeps a known non-slippage revert as TransactionReverted with the decoded reason', async () => {
    const error = await landedSwapError(evmRevert({ revertReason: '0x2c4029e9' }))

    expect(TransactionReverted.matchesError(error)).toBe(true)
    if (!TransactionReverted.matchesError(error)) throw new Error('expected TransactionReverted')
    expect(error.reason).toBe('Command execution failed')
  })

  it('maps an ERC20 balance revert string to InsufficientBalance before out of gas', async () => {
    const error = await landedSwapError(
      evmRevert({
        revertReason: encodeErrorString('ERC20: transfer amount exceeds balance'),
        gasUsed: 100n,
        gasLimit: 100n,
      }),
    )

    expect(InsufficientBalance.matchesError(error)).toBe(true)
    if (!InsufficientBalance.matchesError(error)) throw new Error('expected InsufficientBalance')
    expect(OutOfGas.matchesError(error)).toBe(false)
    expect(error.reason).toBe('Insufficient token balance')
  })

  it('classifies out of gas when gasUsed / gasLimit is at least 0.95 and nothing earlier matched', async () => {
    const atThreshold = await landedSwapError(
      evmRevert({ revertReason: '0x2c4029e9', gasUsed: 95n, gasLimit: 100n }),
    )
    const below = await landedSwapError(
      evmRevert({ revertReason: '0x2c4029e9', gasUsed: 94n, gasLimit: 100n }),
    )

    expect(OutOfGas.matchesError(atThreshold)).toBe(true)
    if (!OutOfGas.matchesError(atThreshold)) throw new Error('expected OutOfGas')
    expect(atThreshold.gasUsed).toBe(95n)
    expect(atThreshold.gasLimit).toBe(100n)
    expect(TransactionReverted.matchesError(below)).toBe(true)
    if (!TransactionReverted.matchesError(below)) throw new Error('expected TransactionReverted')
    expect(below.reason).toBe('Command execution failed')
  })

  it('compares tokenIn balance only after revert decoding and out of gas miss', async () => {
    const readTokenInBalance = vi.fn(async () => 4n)
    const low = await landedSwapError(
      evmRevert({ gasUsed: 10n, gasLimit: 100n, revertReason: '0x2c4029e9' }),
      {
        amountIn: 5n,
        tokenInAddress: '0x0000000000000000000000000000000000000002',
        taker: '0x0000000000000000000000000000000000000001',
        readTokenInBalance,
      },
    )
    expect(InsufficientBalance.matchesError(low)).toBe(true)
    if (!InsufficientBalance.matchesError(low)) throw new Error('expected InsufficientBalance')
    expect(low.balance).toBe(4n)
    expect(low.amountIn).toBe(5n)
    expect(readTokenInBalance).toHaveBeenCalledWith({
      tokenAddress: '0x0000000000000000000000000000000000000002',
      walletAddress: '0x0000000000000000000000000000000000000001',
      blockNumber: 10n,
    })

    readTokenInBalance.mockClear()
    const slippage = await landedSwapError(
      evmRevert({ revertReason: '0x97a6f3b9', gasUsed: 10n, gasLimit: 100n }),
      {
        amountIn: 5n,
        tokenInAddress: '0x0000000000000000000000000000000000000002',
        taker: '0x0000000000000000000000000000000000000001',
        readTokenInBalance,
      },
    )
    expect(SlippageExceeded.matchesError(slippage)).toBe(true)
    expect(readTokenInBalance).not.toHaveBeenCalled()

    const enough = await landedSwapError(evmRevert({ revertReason: '0x2c4029e9', gasUsed: 10n }), {
      amountIn: 5n,
      tokenInAddress: '0x0000000000000000000000000000000000000002',
      taker: '0x0000000000000000000000000000000000000001',
      readTokenInBalance: async () => 5n,
    })
    expect(TransactionReverted.matchesError(enough)).toBe(true)
    if (!TransactionReverted.matchesError(enough)) throw new Error('expected TransactionReverted')
    expect(enough.reason).toBe('Command execution failed')
  })

  it('decodes Panic without treating it as a typed failure ahead of out of gas', async () => {
    const panic = await landedSwapError(
      evmRevert({
        revertReason: `0x4e487b71${'0'.repeat(63)}1`,
      }),
    )
    expect(TransactionReverted.matchesError(panic)).toBe(true)
    if (!TransactionReverted.matchesError(panic)) throw new Error('expected TransactionReverted')
    expect(panic.reason).toBe('Panic(0x1)')

    const gassy = await landedSwapError(
      evmRevert({
        revertReason: `0x4e487b71${'0'.repeat(63)}1`,
        gasUsed: 95n,
        gasLimit: 100n,
      }),
    )
    expect(OutOfGas.matchesError(gassy)).toBe(true)
  })
})
