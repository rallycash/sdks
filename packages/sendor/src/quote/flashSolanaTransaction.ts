import { getBase58Decoder, getBase58Encoder, getBase64Decoder } from '@solana/kit'

export type FlashSolanaAccount = {
  pubkey: string
  isSigner: boolean
  isWritable: boolean
}

export type FlashSolanaInstruction = {
  programId: string
  accounts: readonly FlashSolanaAccount[]
  data: string
}

type AccountMeta = {
  address: string
  bytes: Uint8Array
  isSigner: boolean
  isWritable: boolean
}

/**
 * @description Unsigned legacy transaction, base64, with zeroed signature slots.
 * The funder signs it, then Flash broadcasts it from `POST /setup-transaction`.
 */
export function compileUnsignedLegacyTransaction(input: {
  feePayer: string
  blockhash: string
  instructions: readonly FlashSolanaInstruction[]
}): string {
  const blockhash = base58Bytes(input.blockhash, 'blockhash')
  if (blockhash.length !== 32) {
    throw new Error('Solana blockhash must be 32 bytes')
  }
  const accounts = orderedAccounts(input.feePayer, input.instructions)
  const signerCount = accounts.filter((account) => account.isSigner).length
  const readonlySigners = accounts.filter(
    (account) => account.isSigner && !account.isWritable,
  ).length
  const readonlyUnsigned = accounts.filter(
    (account) => !account.isSigner && !account.isWritable,
  ).length
  const message = concat([
    Uint8Array.of(signerCount, readonlySigners, readonlyUnsigned),
    shortvec(accounts.length),
    ...accounts.map((account) => account.bytes),
    blockhash,
    shortvec(input.instructions.length),
    ...input.instructions.map((instruction) => encodeInstruction(instruction, accounts)),
  ])
  const wire = concat([shortvec(signerCount), new Uint8Array(64 * signerCount), message])
  return getBase64Decoder().decode(wire)
}

export function firstSignatureBase58(serializedBase64: string): string {
  const bytes = base64ToBytes(serializedBase64)
  let offset = 0
  let length = 0
  let shift = 0
  while (offset < bytes.length) {
    const byte = bytes[offset]
    if (byte === undefined) break
    offset += 1
    length |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) break
    shift += 7
  }
  const signature = bytes.slice(offset, offset + 64)
  if (length < 1 || signature.length !== 64) {
    throw new Error('Solana transaction is missing a signature')
  }
  return getBase58Decoder().decode(signature)
}

function orderedAccounts(
  feePayer: string,
  instructions: readonly FlashSolanaInstruction[],
): AccountMeta[] {
  const byAddress = new Map<string, AccountMeta>()
  const touch = (address: string, isSigner: boolean, isWritable: boolean) => {
    const current = byAddress.get(address)
    if (current) {
      current.isSigner = current.isSigner || isSigner
      current.isWritable = current.isWritable || isWritable
      return
    }
    byAddress.set(address, {
      address,
      bytes: base58Bytes(address, 'account'),
      isSigner,
      isWritable,
    })
  }
  touch(feePayer, true, true)
  for (const instruction of instructions) {
    touch(instruction.programId, false, false)
    for (const account of instruction.accounts) {
      touch(account.pubkey, account.isSigner, account.isWritable)
    }
  }
  const fee = byAddress.get(feePayer)
  if (!fee || fee.bytes.length !== 32) {
    throw new Error('Solana fee payer must be a 32-byte address')
  }
  fee.isSigner = true
  fee.isWritable = true
  const rest = [...byAddress.values()].filter((account) => account.address !== feePayer)
  rest.sort((left, right) => rank(left) - rank(right))
  return [fee, ...rest]
}

function rank(account: AccountMeta): number {
  if (account.isSigner && account.isWritable) return 0
  if (account.isSigner) return 1
  if (account.isWritable) return 2
  return 3
}

function encodeInstruction(
  instruction: FlashSolanaInstruction,
  accounts: readonly AccountMeta[],
): Uint8Array {
  const programIndex = accounts.findIndex((account) => account.address === instruction.programId)
  if (programIndex < 0) throw new Error('Solana instruction program is missing')
  const indexes = instruction.accounts.map((account) => {
    const index = accounts.findIndex((candidate) => candidate.address === account.pubkey)
    if (index < 0) throw new Error('Solana instruction account is missing')
    return index
  })
  const data = base58Bytes(instruction.data, 'instruction data')
  return concat([
    Uint8Array.of(programIndex),
    shortvec(indexes.length),
    Uint8Array.from(indexes),
    shortvec(data.length),
    data,
  ])
}

function base58Bytes(value: string, label: string): Uint8Array {
  if (!value) throw new Error(`Solana ${label} is empty`)
  const encoded = getBase58Encoder().encode(value)
  return encoded instanceof Uint8Array ? encoded : Uint8Array.from(encoded)
}

function shortvec(length: number): Uint8Array {
  const bytes: number[] = []
  let remaining = length
  while (true) {
    let byte = remaining & 0x7f
    remaining >>= 7
    if (remaining === 0) {
      bytes.push(byte)
      break
    }
    byte |= 0x80
    bytes.push(byte)
  }
  return Uint8Array.from(bytes)
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}
