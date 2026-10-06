import { describe, expect, it } from 'vitest'
import {
  SendorConfigError,
  SendorNoWalletError,
  SendorTransportError,
  SlippageExceeded,
  SwapPreparationFailed,
  TransactionDropped,
  TransactionReverted,
  TransactionTimeout,
} from './errors.js'

describe('SendorError.matchesError', () => {
  it('accepts its own class and rejects a plain Error and a sibling', () => {
    const transport = new SendorTransportError('evm', 'rpc unavailable')

    expect(SendorTransportError.matchesError(transport)).toBe(true)
    if (SendorTransportError.matchesError(transport)) {
      expect(transport.message).toBe('rpc unavailable')
      expect(transport.source).toBe('evm')
    }

    expect(SendorTransportError.matchesError(new Error('plain'))).toBe(false)
    expect(
      SendorTransportError.matchesError(new SendorConfigError('missing api key')),
    ).toBe(false)
  })

  it('matches swap failure classes and keeps their fields', () => {
    const reverted = new TransactionReverted({ txHash: '0xabc', reason: 'TooMuchSlippage' })
    const dropped = new TransactionDropped('0xabc')
    const timedOut = new TransactionTimeout('0xabc')
    const slippage = new SlippageExceeded({
      expectedMinAmountOut: 90n,
      quotedAmountOut: 100n,
      amountOut: 1n,
    })

    expect(TransactionReverted.matchesError(reverted)).toBe(true)
    expect(reverted.txHash).toBe('0xabc')
    expect(reverted.reason).toBe('TooMuchSlippage')
    expect(reverted.message).toBe('transaction 0xabc reverted: TooMuchSlippage')

    expect(TransactionDropped.matchesError(dropped)).toBe(true)
    expect(dropped.txHash).toBe('0xabc')
    expect(TransactionTimeout.matchesError(timedOut)).toBe(true)
    expect(timedOut.txHash).toBe('0xabc')
    expect(SlippageExceeded.matchesError(slippage)).toBe(true)
    expect(slippage.expectedMinAmountOut).toBe(90n)
    expect(slippage.amountOut).toBe(1n)

    expect(TransactionReverted.matchesError(dropped)).toBe(false)
    expect(SendorTransportError.matchesError(reverted)).toBe(false)
  })

  it('keeps the underlying message and cause', () => {
    const revertCause = new Error('execution reverted: InsufficientBalance')
    const reverted = new TransactionReverted({
      txHash: '0xabc',
      reason: 'InsufficientBalance',
      cause: revertCause,
    })
    expect(reverted.message).toContain(revertCause.message)
    expect(reverted.cause).toBe(revertCause)
    expect(reverted.reason).toBe('InsufficientBalance')

    const timeoutCause = new Error('timed out waiting for signature 0xabc')
    const timedOut = new TransactionTimeout('0xabc', timeoutCause)
    expect(timedOut.message).toContain(timeoutCause.message)
    expect(timedOut.cause).toBe(timeoutCause)

    const droppedCause = new Error('transaction not found in mempool')
    const dropped = new TransactionDropped('0xabc', droppedCause)
    expect(dropped.message).toContain(droppedCause.message)
    expect(dropped.cause).toBe(droppedCause)

    const slippageCause = new Error('Too little received')
    const slippage = new SlippageExceeded({ reason: 'slippage', cause: slippageCause })
    expect(slippage.message).toContain(slippageCause.message)
    expect(slippage.cause).toBe(slippageCause)

    const prepCause = new SendorNoWalletError()
    const prepared = new SwapPreparationFailed(prepCause)
    expect(SwapPreparationFailed.matchesError(prepared)).toBe(true)
    expect(prepared.message).toContain('send requires a wallet transport')
    expect(prepared.message).toContain(prepCause.message)
    expect(prepared.cause).toBe(prepCause)
    expect(prepared._isSendorError).toBe(true)
    expect(SwapPreparationFailed.errorName).toBe('SwapPreparationFailed')
  })
})