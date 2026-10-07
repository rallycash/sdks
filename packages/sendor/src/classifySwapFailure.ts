import { parseRevertOutput } from './evm/decodeRevertReason.js'
import {
  InsufficientBalance,
  OutOfGas,
  SendorError,
  SendorTransportError,
  SlippageExceeded,
  TransactionDropped,
  TransactionReverted,
  TransactionTimeout,
} from './errors.js'
import type { Quote, TxReceipt } from './types.js'
import type { SvmParsedTransaction } from './svm/svmTransaction.js'

const SLIPPAGE_SELECTORS = ['0x97a6f3b9', '0x849eaf98', '0x39d35496', '0x8b063d73']

// 6001 is Jupiter / Arena SlippageToleranceExceeded.
// OKX DEX router 6010 is "min return not reached". Raydium CLMM 6018 (0x1782) is TooLittleOutputReceived.
const SOLANA_SLIPPAGE_CUSTOM_CODES = new Set<number>([6001, 6010, 6018])
const SOLANA_INSUFFICIENT_FUNDS = new Set<string>(['InsufficientFunds', 'InsufficientFundsForRent'])

export type LandedSwapContext = {
  amountIn?: bigint
  tokenInAddress?: string
  taker?: string
  readTokenInBalance?: (input: {
    tokenAddress: string
    walletAddress: string
    blockNumber: bigint
  }) => Promise<bigint>
}

export type LandedSwapFailure =
  | TransactionReverted
  | SlippageExceeded
  | OutOfGas
  | InsufficientBalance

export function isSlippageReason(value: string | null | undefined): boolean {
  if (!value) return false
  if (isSolanaMinReturnError(value)) return true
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

export async function landedSwapError(
  receipt: TxReceipt,
  context?: LandedSwapContext,
): Promise<LandedSwapFailure | null> {
  if (receipt.chainType === 'evm' && receipt.status === 'reverted') {
    return classifyEvmRevert(receipt, context)
  }

  if (receipt.chainType === 'svm' && receipt.transaction?.meta?.err) {
    return classifySvmRevert(receipt.signature, receipt.transaction)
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
    OutOfGas.matchesError(error) ||
    InsufficientBalance.matchesError(error) ||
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

function isSolanaMinReturnError(value: unknown): boolean {
  const code = solanaInstructionCustomCode(value)
  return code != null && SOLANA_SLIPPAGE_CUSTOM_CODES.has(code)
}

const OUT_OF_GAS_NUMERATOR = 95n
const OUT_OF_GAS_DENOMINATOR = 100n

async function classifyEvmRevert(
  receipt: Extract<TxReceipt, { chainType: 'evm' }>,
  context: LandedSwapContext | undefined,
): Promise<LandedSwapFailure> {
  const raw = receipt.revertReason?.trim() ? receipt.revertReason.trim() : null
  if (raw && isSlippageReason(raw)) {
    return new SlippageExceeded({ reason: raw })
  }

  const parsed = raw ? parseRevertOutput(raw) : null
  if (parsed) {
    if (
      parsed.failureCode === 'SLIPPAGE_EXCEEDED' ||
      isSlippageReason(parsed.name) ||
      isSlippageReason(parsed.reason)
    ) {
      return new SlippageExceeded({ reason: parsed.reason })
    }
    if (parsed.failureCode === 'INSUFFICIENT_IN_AMOUNT') {
      return new InsufficientBalance({ txHash: receipt.hash, reason: parsed.reason })
    }
    if (parsed.failureCode) {
      return new TransactionReverted({ txHash: receipt.hash, reason: parsed.reason })
    }
  }

  const gasLimit = receipt.gasLimit
  if (isOutOfGas(receipt.gasUsed, gasLimit)) {
    return new OutOfGas({
      txHash: receipt.hash,
      gasUsed: receipt.gasUsed,
      gasLimit,
    })
  }

  const balanceError = await insufficientBalanceFromRead(receipt, context)
  if (balanceError) return balanceError

  const reason = parsed?.reason ?? raw
  return new TransactionReverted({ txHash: receipt.hash, reason })
}

function isOutOfGas(gasUsed: bigint, gasLimit: bigint | undefined): gasLimit is bigint {
  if (gasLimit == null || gasLimit <= 0n) return false
  return gasUsed * OUT_OF_GAS_DENOMINATOR >= gasLimit * OUT_OF_GAS_NUMERATOR
}

async function insufficientBalanceFromRead(
  receipt: Extract<TxReceipt, { chainType: 'evm' }>,
  context: LandedSwapContext | undefined,
): Promise<InsufficientBalance | null> {
  const read = context?.readTokenInBalance
  const amountIn = context?.amountIn
  const taker = context?.taker
  const tokenInAddress = context?.tokenInAddress
  if (!read || amountIn == null || !taker || !tokenInAddress) return null

  let balance: bigint
  try {
    balance = await read({
      tokenAddress: tokenInAddress,
      walletAddress: taker,
      blockNumber: receipt.blockNumber,
    })
  } catch {
    return null
  }
  if (balance >= amountIn) return null
  return new InsufficientBalance({
    txHash: receipt.hash,
    balance,
    amountIn,
    reason: `insufficient balance: had ${balance}, needed ${amountIn}`,
  })
}

function classifySvmRevert(
  signature: string,
  transaction: SvmParsedTransaction,
): LandedSwapFailure {
  const err = transaction.meta?.err
  const reason = describeCause(err)
  const logs = svmLogMessages(transaction)
  if (isSolanaMinReturnError(err) || isSlippageReason(reason)) {
    return new SlippageExceeded({ reason })
  }
  const slippageLog = logs.find((log) => log.toLowerCase().includes('slippage'))
  if (slippageLog) {
    return new SlippageExceeded({ reason: slippageLog })
  }
  const insufficientLog = logs.find((log) => {
    const lower = log.toLowerCase()
    return lower.includes('insufficient funds') || lower.includes('insufficient lamports')
  })
  if (insufficientLog) {
    return new InsufficientBalance({ txHash: signature, reason: insufficientLog })
  }
  if (isSolanaInsufficientFunds(err)) {
    return new InsufficientBalance({
      txHash: signature,
      reason: reason || 'InsufficientFunds',
    })
  }
  return new TransactionReverted({
    txHash: signature,
    reason: reason || null,
  })
}

function svmLogMessages(transaction: SvmParsedTransaction): string[] {
  const logs = transaction.meta?.logMessages
  if (!logs) return []
  return logs.filter((log): log is string => typeof log === 'string')
}

function isSolanaInsufficientFunds(value: unknown): boolean {
  const detail = instructionErrorDetail(value)
  if (typeof detail === 'string' && SOLANA_INSUFFICIENT_FUNDS.has(detail)) return true
  if (isRecord(detail)) {
    for (const key of Object.keys(detail)) {
      if (SOLANA_INSUFFICIENT_FUNDS.has(key)) return true
    }
  }
  if (typeof value !== 'string') return false
  return /"InstructionError"\s*:\s*\[\s*\d+\s*,\s*"(InsufficientFunds|InsufficientFundsForRent)"\s*\]/.test(
    value,
  )
}

function instructionErrorDetail(value: unknown): unknown {
  const record = recordFrom(value)
  if (!record) return null
  const instructionError = record.InstructionError
  if (!Array.isArray(instructionError) || instructionError.length < 2) return null
  return instructionError[1]
}

function recordFrom(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value
  if (typeof value !== 'string') return null
  const parsed = parseJson(value)
  return isRecord(parsed) ? parsed : null
}

function solanaInstructionCustomCode(value: unknown): number | null {
  const fromRecord = customCodeFromErrorRecord(value)
  if (fromRecord != null) return fromRecord
  if (typeof value !== 'string') return null
  const parsed = parseJson(value)
  if (parsed !== undefined) {
    const fromParsed = customCodeFromErrorRecord(parsed)
    if (fromParsed != null) return fromParsed
  }
  return customCodeFromInstructionText(value)
}

function customCodeFromErrorRecord(value: unknown): number | null {
  const detail = instructionErrorDetail(value)
  if (!isRecord(detail)) return null
  return integerCode(detail.Custom)
}

function customCodeFromInstructionText(value: string): number | null {
  const match = value.match(
    /"InstructionError"\s*:\s*\[\s*\d+\s*,\s*\{\s*"Custom"\s*:\s*(\d+)\s*\}/,
  )
  const digits = match?.[1]
  if (!digits) return null
  return integerCode(Number(digits))
}

function integerCode(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'bigint') {
    const asNumber = Number(value)
    return Number.isSafeInteger(asNumber) ? asNumber : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isInteger(parsed) ? parsed : null
  }
  return null
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
