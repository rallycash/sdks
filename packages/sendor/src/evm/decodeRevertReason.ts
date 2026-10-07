import {
  REVERT_ERROR_MAP,
  REVERT_STRING_MAP,
  type RevertErrorInfo,
  type RevertFailureCode,
} from './revertErrorMap.js'

const ERROR_STRING_SELECTOR = '08c379a0'
const PANIC_SELECTOR = '4e487b71'

export type ParsedRevert = {
  failureCode: RevertFailureCode | null
  name: string
  reason: string
}

export function parseRevertOutput(output: string): ParsedRevert | null {
  const known = findKnownRevertError(output)
  if (known) return toParsed(known)

  const panic = decodePanic(output)
  if (panic) {
    return { failureCode: null, name: 'Panic', reason: panic }
  }

  const fromAbi = findRevertStringMatch(output)
  if (fromAbi) return toParsed(fromAbi)

  const plain = matchPlainRevertString(output)
  if (plain) return toParsed(plain)
  return null
}

function toParsed(info: RevertErrorInfo): ParsedRevert {
  return {
    failureCode: info.failureCode ?? null,
    name: info.name,
    reason: info.userFriendlyDescription ?? info.description,
  }
}

function findKnownRevertError(output: string): RevertErrorInfo | null {
  const haystack = output.toLowerCase()
  for (const [selector, info] of Object.entries(REVERT_ERROR_MAP)) {
    if (haystack.includes(selector)) return info
  }
  return null
}

function decodePanic(output: string): string | null {
  const hex = output.startsWith('0x') ? output.slice(2) : output
  const selectorIndex = hex.toLowerCase().indexOf(PANIC_SELECTOR)
  if (selectorIndex === -1) return null
  const dataHex = hex.slice(selectorIndex + PANIC_SELECTOR.length)
  if (dataHex.length < 64) return null
  try {
    const code = BigInt(`0x${dataHex.slice(0, 64)}`)
    return `Panic(0x${code.toString(16)})`
  } catch {
    return null
  }
}

function findRevertStringMatch(output: string): RevertErrorInfo | null {
  const revertString = decodeRevertString(output)
  if (!revertString) return null

  for (const [pattern, info] of Object.entries(REVERT_STRING_MAP)) {
    if (revertString.includes(pattern)) return info
  }

  return {
    name: 'Revert',
    description: revertString,
  }
}

function matchPlainRevertString(output: string): RevertErrorInfo | null {
  if (output.trim().toLowerCase().startsWith('0x')) return null
  for (const [pattern, info] of Object.entries(REVERT_STRING_MAP)) {
    if (output.includes(pattern)) return info
  }
  return null
}

function decodeRevertString(output: string): string | null {
  const hex = output.startsWith('0x') ? output.slice(2) : output
  const selectorIndex = hex.toLowerCase().indexOf(ERROR_STRING_SELECTOR)
  if (selectorIndex === -1) return null

  try {
    const dataHex = hex.slice(selectorIndex + ERROR_STRING_SELECTOR.length)
    if (dataHex.length < 128) return null
    const length = Number.parseInt(dataHex.slice(64, 128), 16)
    if (length === 0 || length > 1024) return null
    if (dataHex.length < 128 + length * 2) return null
    const strBytes = dataHex.slice(128, 128 + length * 2)
    const decoded = strBytes
      .match(/.{1,2}/g)
      ?.map((byte) => String.fromCharCode(Number.parseInt(byte, 16)))
      .join('')
    return decoded ?? null
  } catch {
    return null
  }
}
