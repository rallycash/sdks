import {
  SendorError,
  SendorTransportError,
  SlippageExceeded,
  TransactionDropped,
  TransactionReverted,
  TransactionTimeout,
} from './errors.js'
import type { Quote, TxReceipt } from './types.js'

const SLIPPAGE_SELECTORS = ['0x97a6f3b9', '0x849eaf98', '0x39d35496', '0x8b063d73']

export function isSlippageReason(value: string | null | undefined): boolean {
  if (!value) return false
  const lower = value.toLowerCase()
  if (
    lower.includes('slippage') ||
    lower.includes('too little received') ||
    lower.includes('too much slippage') ||
    lower.includes('toolittlereceived') ||
    lower.includes('toomuchslippage')
  ) {
    return true
  }
  return SLIPPAGE_SELECTORS.some((selector) => lower.includes(selector))
}

export function landedSwapError(receipt: TxReceipt): TransactionReverted | SlippageExceeded | null {
  if (receipt.chainType === 'evm' && receipt.status === 'reverted') {
    const reason = receipt.revertReason?.trim() ? receipt.revertReason.trim() : null
    if (isSlippageReason(reason)) {
      return new SlippageExceeded({ reason })
    }
    return new TransactionReverted({ txHash: receipt.hash, reason })
  }

  if (receipt.chainType === 'svm' && receipt.transaction?.meta?.err) {
    const reason = describeCause(receipt.transaction.meta.err)
    if (isSlippageReason(reason)) {
      return new SlippageExceeded({ reason })
    }
    return new TransactionReverted({
      txHash: receipt.signature,
      reason: reason || null,
    })
  }

  return null
}

export function slippageFromOutput(
  quote: Quote,
  amountOut: bigint,
  receipt: TxReceipt,
): SlippageExceeded | null {
  if (quote.minAmountOut == null || amountOut >= quote.minAmountOut) return null
  if (receipt.chainType === 'evm' && receipt.logs.length === 0) return null
  if (receipt.chainType === 'svm' && receipt.transaction == null) return null
  return new SlippageExceeded({
    expectedMinAmountOut: quote.minAmountOut,
    quotedAmountOut: quote.expectedAmountOut,
    amountOut,
  })
}

export function classifySwapFailure(
  error: unknown,
  transactionId: string | null,
  vm: string,
): Error {
  if (
    TransactionReverted.matchesError(error) ||
    SlippageExceeded.matchesError(error) ||
    TransactionDropped.matchesError(error) ||
    TransactionTimeout.matchesError(error)
  ) {
    return error
  }

  const message = error instanceof Error ? error.message : 'swap failed'
  const causeText = error instanceof Error ? describeCause(error.cause) : ''
  const combined = `${message} ${causeText}`.trim()
  const txHash = transactionId ?? ''

  if (isSlippageReason(combined)) {
    return new SlippageExceeded({ reason: causeText || message, cause: error })
  }
  if (isTimeoutMessage(combined)) {
    return new TransactionTimeout(txHash, error)
  }
  if (isDroppedMessage(combined)) {
    return new TransactionDropped(txHash, error)
  }
  if (isRevertOrProgram(combined)) {
    const fromMessage = message.match(/reverted:\s*(.+)$/i)?.[1]?.trim()
    return new TransactionReverted({
      txHash,
      reason: fromMessage || causeText || message || null,
      cause: error,
    })
  }
  if (error instanceof SendorError) return error
  return new SendorTransportError(vm, message, { cause: error })
}

function isTimeoutMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('timed out') || lower.includes('timeout') || lower.includes('time out')
}

function isDroppedMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('dropped') ||
    lower.includes('not found in mempool') ||
    lower.includes('not in mempool') ||
    lower.includes('not in the mempool')
  )
}

function isRevertOrProgram(message: string): boolean {
  return (
    /reverted/i.test(message) ||
    /^transaction .+ failed$/i.test(message.trim()) ||
    /program error/i.test(message) ||
    /instruction error/i.test(message)
  )
}

function describeCause(cause: unknown): string {
  if (cause == null) return ''
  if (typeof cause === 'string') return cause
  if (cause instanceof Error) return cause.message
  try {
    return JSON.stringify(cause)
  } catch {
    return ''
  }
}
