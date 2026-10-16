const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/

export function isEvmAddress(address: string): boolean {
  return EVM_ADDRESS.test(address)
}

export function isSolanaAddress(value: string): boolean {
  if (!value || isEvmAddress(value)) return false
  let magnitude = 0n
  for (const char of value) {
    const digit = BASE58.indexOf(char)
    if (digit < 0) return false
    magnitude = magnitude * 58n + BigInt(digit)
  }
  let payloadBytes = 0
  let rest = magnitude
  while (rest > 0n) {
    rest >>= 8n
    payloadBytes += 1
  }
  let leadingZeros = 0
  for (const char of value) {
    if (char !== '1') break
    leadingZeros += 1
  }
  return leadingZeros + payloadBytes === 32
}
