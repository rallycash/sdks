import { getBase58Decoder, getBase64Encoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import {
  compileUnsignedLegacyTransaction,
  firstSignatureBase58,
} from './flashSolanaTransaction.js'

const feePayer = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const programId = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const blockhash = 'So11111111111111111111111111111111111111112'

describe('compileUnsignedLegacyTransaction', () => {
  it('puts the fee payer first and leaves the signature slot empty', () => {
    const serialized = compileUnsignedLegacyTransaction({
      feePayer,
      blockhash,
      instructions: [
        {
          programId,
          accounts: [{ pubkey: feePayer, isSigner: true, isWritable: true }],
          data: getBase58Decoder().decode(Uint8Array.of(1, 2, 3)),
        },
      ],
    })
    const wire = getBase64Encoder().encode(serialized)
    expect(wire[0]).toBe(1)
    expect(wire.slice(1, 65)).toEqual(new Uint8Array(64))
    expect(wire[65]).toBe(1)
    expect(firstSignatureBase58(serialized)).toBe(getBase58Decoder().decode(new Uint8Array(64)))
  })
})
