import { sha256 } from '@noble/hashes/sha2'
import {
  address,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Address,
  type CompiledTransactionMessage,
  type CompiledTransactionMessageWithLifetime,
  type Transaction,
  type TransactionMessageBytes,
} from '@solana/kit'
import { SendorTransportError } from '../errors.js'
import type { TipSkipReason } from '../types.js'
import type { Lamports, MicroLamportsPerCu } from './landing.js'

type CompiledMessage = (CompiledTransactionMessage & CompiledTransactionMessageWithLifetime) & {
  version: 'legacy' | 0
}
type CompiledInstruction = CompiledMessage['instructions'][number]

export type CompiledWire = { readonly transaction: Transaction; readonly message: CompiledMessage }

export type ComputeUnitPriceClamp = { min: MicroLamportsPerCu; max: MicroLamportsPerCu }

const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const COMPUTE_BUDGET_PROGRAM = address('ComputeBudget111111111111111111111111111111')
const SYSTEM_TRANSFER = 2
const SET_COMPUTE_UNIT_LIMIT = { discriminator: 2, length: 5 } as const
const SET_COMPUTE_UNIT_PRICE = { discriminator: 3, length: 9 } as const
const MAX_COMPUTE_UNIT_LIMIT = 1_400_000
const TIP_COMPUTE_UNITS = 1_000
const MAX_TRANSACTION_BYTES = 1_232
const MAX_ACCOUNTS = 256

export function parseWire(base64: string): CompiledWire {
  let transaction: Transaction
  let message: CompiledTransactionMessage & CompiledTransactionMessageWithLifetime
  try {
    transaction = getTransactionDecoder().decode(getBase64Encoder().encode(base64))
    message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes)
  } catch (error) {
    throw new SendorTransportError('svm', 'svm transaction bytes are not a valid transaction', {
      cause: error,
    })
  }
  if (message.version !== 'legacy' && message.version !== 0) {
    throw new SendorTransportError('svm', `svm message version ${message.version} is unsupported`)
  }
  return { transaction, message: { ...message, version: message.version } }
}

export function encodeWire(wire: CompiledWire): string {
  return getBase64EncodedWireTransaction(wire.transaction)
}

/** Base58 fee-payer signature. Throws when the fee payer has not signed. */
export function firstSignature(wire: CompiledWire): string {
  const signature = Object.values(wire.transaction.signatures)[0]
  if (!signature || signature.every((byte) => byte === 0)) {
    throw new SendorTransportError('svm', 'signed transaction has no fee payer signature')
  }
  return getBase58Decoder().decode(signature)
}

/**
 * Appends SystemProgram.transfer(feePayer -> Nozomi tip account) to the compiled message without
 * resolving lookup tables. New static keys go at the end of their header section and every
 * instruction index at or past an insertion point shifts, lookup-table indexes included.
 */
export function addTip(
  wire: CompiledWire,
  lamports: Lamports,
  computeUnitPrice: ComputeUnitPriceClamp | undefined,
  tipAccounts: readonly Address[],
): { wire: CompiledWire; skipped: Extract<TipSkipReason, 'co-signed' | 'too-large'> | null } {
  if (isCoSigned(wire)) return { wire, skipped: 'co-signed' }
  if (tipAccounts.length === 0) {
    throw new SendorTransportError('svm', 'landing tip accounts are empty')
  }

  const tipAccount = tipAccountFor(encodeWire(wire), tipAccounts)
  // Inserting the System Program as a static key is wrong when a lookup table already
  // loads that address. The compiled message does not list lookup-table contents, and
  // reading them would be a round trip on every tipped swap that does not already
  // invoke the System Program. A duplicate is rejected by the runtime before execution.
  const withTipAccount = ensureStaticAccount(wire.message, tipAccount, 'writable')
  const withSystem = ensureStaticAccount(withTipAccount.message, SYSTEM_PROGRAM, 'readonly')
  let message = withSystem.message

  let instructions = message.instructions.map((instruction) =>
    isComputeBudget(message, instruction, SET_COMPUTE_UNIT_LIMIT)
      ? { ...instruction, data: withExtraComputeUnits(instruction.data) }
      : instruction,
  )
  if (computeUnitPrice) {
    const priced = clampComputeUnitPrice(message, instructions, computeUnitPrice)
    message = priced.message
    instructions = priced.instructions
  }
  instructions.push({
    programAddressIndex: withSystem.index,
    accountIndices: [0, withTipAccount.index],
    data: transferData(lamports),
  })
  message = { ...message, instructions }

  if (loadedAccountCount(message) > MAX_ACCOUNTS) return { wire, skipped: 'too-large' }
  const transaction: Transaction = {
    messageBytes: getCompiledTransactionMessageEncoder().encode(
      message,
    ) as TransactionMessageBytes,
    signatures: wire.transaction.signatures,
  }
  if (getTransactionEncoder().encode(transaction).length > MAX_TRANSACTION_BYTES) {
    return { wire, skipped: 'too-large' }
  }
  return { wire: { transaction, message }, skipped: null }
}

/** Sum of SystemProgram transfers from the fee payer to a Nozomi tip account. */
export function readTip(wire: CompiledWire, tipAccounts: ReadonlySet<Address>): Lamports | null {
  const { staticAccounts, instructions } = wire.message
  let total = 0n
  for (const instruction of instructions) {
    if (staticAccounts[instruction.programAddressIndex] !== SYSTEM_PROGRAM) continue
    const data = instruction.data
    const [from, to] = instruction.accountIndices ?? []
    if (!data || data.length !== 12 || from !== 0 || to === undefined) continue
    const recipient = staticAccounts[to]
    if (!recipient || !tipAccounts.has(recipient)) continue
    const view = dataView(data)
    if (view.getUint32(0, true) !== SYSTEM_TRANSFER) continue
    total += view.getBigUint64(4, true)
  }
  return total > 0n ? (total as Lamports) : null
}

function tipAccountFor(serialized: string, tipAccounts: readonly Address[]): Address {
  const digest = sha256(new TextEncoder().encode(serialized))
  const index = dataView(digest).getUint32(0, false) % tipAccounts.length
  const account = tipAccounts[index]
  if (!account) throw new SendorTransportError('svm', 'tip account index out of range')
  return account
}

function isCoSigned(wire: CompiledWire): boolean {
  return Object.values(wire.transaction.signatures)
    .slice(1)
    .some((signature) => signature?.some((byte) => byte !== 0) === true)
}

function ensureStaticAccount(
  message: CompiledMessage,
  account: Address,
  role: 'writable' | 'readonly',
): { message: CompiledMessage; index: number } {
  const { header, staticAccounts } = message
  const existing = staticAccounts.indexOf(account)
  const readonlyStart = staticAccounts.length - header.numReadonlyNonSignerAccounts
  if (existing >= 0) {
    const writable =
      existing < header.numSignerAccounts - header.numReadonlySignerAccounts ||
      (existing >= header.numSignerAccounts && existing < readonlyStart)
    if (role === 'writable' && !writable) {
      throw new SendorTransportError('svm', `${account} is already a read-only account`)
    }
    return { message, index: existing }
  }
  const at = role === 'writable' ? readonlyStart : staticAccounts.length
  const shift = (index: number) => (index >= at ? index + 1 : index)
  return {
    index: at,
    message: {
      ...message,
      header:
        role === 'readonly'
          ? { ...header, numReadonlyNonSignerAccounts: header.numReadonlyNonSignerAccounts + 1 }
          : header,
      staticAccounts: [...staticAccounts.slice(0, at), account, ...staticAccounts.slice(at)],
      instructions: message.instructions.map((instruction) => ({
        ...instruction,
        programAddressIndex: shift(instruction.programAddressIndex),
        ...(instruction.accountIndices
          ? { accountIndices: instruction.accountIndices.map(shift) }
          : {}),
      })),
    },
  }
}

function clampComputeUnitPrice(
  message: CompiledMessage,
  instructions: CompiledInstruction[],
  clamp: ComputeUnitPriceClamp,
): { message: CompiledMessage; instructions: CompiledInstruction[] } {
  const priced = instructions.findIndex((instruction) =>
    isComputeBudget(message, instruction, SET_COMPUTE_UNIT_PRICE),
  )
  const pricedData = instructions[priced]?.data
  const current = pricedData ? dataView(pricedData).getBigUint64(1, true) : clamp.min
  const price = current < clamp.min ? clamp.min : current > clamp.max ? clamp.max : current
  const data = new Uint8Array(SET_COMPUTE_UNIT_PRICE.length)
  data[0] = SET_COMPUTE_UNIT_PRICE.discriminator
  dataView(data).setBigUint64(1, price, true)
  if (priced >= 0) {
    return {
      message,
      instructions: instructions.map((instruction, index) =>
        index === priced ? { ...instruction, data } : instruction,
      ),
    }
  }
  const ensured = ensureStaticAccount(
    { ...message, instructions },
    COMPUTE_BUDGET_PROGRAM,
    'readonly',
  )
  return {
    message: ensured.message,
    instructions: [{ programAddressIndex: ensured.index, data }, ...ensured.message.instructions],
  }
}

function isComputeBudget(
  message: CompiledMessage,
  instruction: CompiledInstruction,
  kind: { discriminator: number; length: number },
): boolean {
  return (
    message.staticAccounts[instruction.programAddressIndex] === COMPUTE_BUDGET_PROGRAM &&
    instruction.data?.length === kind.length &&
    instruction.data[0] === kind.discriminator
  )
}

function withExtraComputeUnits(data: CompiledInstruction['data']): Uint8Array {
  const next = Uint8Array.from(data ?? [])
  const view = dataView(next)
  view.setUint32(1, Math.min(view.getUint32(1, true) + TIP_COMPUTE_UNITS, MAX_COMPUTE_UNIT_LIMIT), true)
  return next
}

function transferData(lamports: Lamports): Uint8Array {
  const data = new Uint8Array(12)
  const view = dataView(data)
  view.setUint32(0, SYSTEM_TRANSFER, true)
  view.setBigUint64(4, lamports, true)
  return data
}

function loadedAccountCount(message: CompiledMessage): number {
  const lookups = message.version === 0 ? (message.addressTableLookups ?? []) : []
  return lookups.reduce(
    (count, lookup) => count + lookup.writableIndexes.length + lookup.readonlyIndexes.length,
    message.staticAccounts.length,
  )
}

function dataView(bytes: { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
