import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from '@solana/kit'
import { SendorTransportError } from '../errors.js'
import type { SvmRpcLike } from '../svm/svmRpc.js'

const LOOKUP_TABLE_META_SIZE = 56

export type ZeroExSolanaInstruction = {
  program_id?: number[]
  data?: number[]
  accounts?: Array<{
    is_signer?: boolean
    is_writable?: boolean
    pubkey?: number[]
  }>
}

function bytesToAddress(bytes: readonly number[], label: string): Address {
  if (bytes.length !== 32) {
    throw new SendorTransportError('0x', `${label} must be 32 bytes`)
  }
  return getAddressDecoder().decode(Uint8Array.from(bytes))
}

function accountRole(isSigner: boolean, isWritable: boolean): AccountRole {
  if (isSigner && isWritable) return AccountRole.WRITABLE_SIGNER
  if (isSigner) return AccountRole.READONLY_SIGNER
  if (isWritable) return AccountRole.WRITABLE
  return AccountRole.READONLY
}

function toInstruction(raw: ZeroExSolanaInstruction): Instruction {
  const programId = raw.program_id
  if (!programId) {
    throw new SendorTransportError('0x', 'Solana instruction is missing program_id')
  }
  const instruction: Instruction = {
    programAddress: bytesToAddress(programId, 'program_id'),
  }
  if (raw.data) {
    return {
      ...instruction,
      data: Uint8Array.from(raw.data),
      accounts: (raw.accounts ?? []).map((account) => ({
        address: bytesToAddress(account.pubkey ?? [], 'account pubkey'),
        role: accountRole(account.is_signer === true, account.is_writable === true),
      })),
    }
  }
  return {
    ...instruction,
    accounts: (raw.accounts ?? []).map((account) => ({
      address: bytesToAddress(account.pubkey ?? [], 'account pubkey'),
      role: accountRole(account.is_signer === true, account.is_writable === true),
    })),
  }
}

async function loadLookupTables(
  tableAddresses: readonly string[],
  rpc: SvmRpcLike,
): Promise<Record<Address, Address[]>> {
  if (!rpc.getMultipleAccounts) {
    throw new SendorTransportError(
      '0x',
      'svm rpc cannot load address lookup tables',
    )
  }
  const response = await rpc
    .getMultipleAccounts(tableAddresses, { encoding: 'base64' })
    .send()
  const accounts = response.value ?? []
  const decoder = getAddressDecoder()
  const tables: Record<string, Address[]> = {}
  for (let index = 0; index < tableAddresses.length; index++) {
    const tableAddress = tableAddresses[index]
    const account = accounts[index]
    if (!tableAddress || !account) {
      throw new SendorTransportError('0x', 'address lookup table account is missing')
    }
    const bytes = getBase64Encoder().encode(account.data[0])
    if (bytes.length < LOOKUP_TABLE_META_SIZE) {
      throw new SendorTransportError('0x', 'address lookup table account is too short')
    }
    const stored: Address[] = []
    for (let offset = LOOKUP_TABLE_META_SIZE; offset + 32 <= bytes.length; offset += 32) {
      stored.push(decoder.decode(bytes.subarray(offset, offset + 32)))
    }
    tables[address(tableAddress)] = stored
  }
  return tables
}

export async function compileZeroExSolanaSwap(input: {
  feePayer: string
  instructions: readonly ZeroExSolanaInstruction[]
  addressLookupTables: readonly string[]
  rpc: SvmRpcLike
}): Promise<string> {
  const latest = await input.rpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send()
  const message = appendTransactionMessageInstructions(
    input.instructions.map(toInstruction),
    setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: blockhash(latest.value.blockhash),
        lastValidBlockHeight: latest.value.lastValidBlockHeight,
      },
      setTransactionMessageFeePayer(
        address(input.feePayer),
        createTransactionMessage({ version: 0 }),
      ),
    ),
  )
  if (input.addressLookupTables.length > 0) {
    const tables = await loadLookupTables(input.addressLookupTables, input.rpc)
    return getBase64EncodedWireTransaction(
      compileTransaction(
        compressTransactionMessageUsingAddressLookupTables(message, tables),
      ),
    )
  }
  return getBase64EncodedWireTransaction(compileTransaction(message))
}
