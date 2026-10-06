export type RelayIntentStatus = {
  status?: string
  details?: string
  inTxHashes?: string[]
  txHashes?: string[]
  slot?: number
  blockNumber?: bigint
  gasUsed?: bigint
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const hashes = value
    .map((entry) => {
      if (typeof entry === 'string') {
        return entry
      }
      if (entry && typeof entry === 'object' && 'txHash' in entry) {
        const hash = (entry as { txHash?: unknown }).txHash
        return typeof hash === 'string' ? hash : null
      }
      return null
    })
    .filter((hash): hash is string => !!hash)
  return hashes.length > 0 ? hashes : undefined
}

export function parseRelayIntentStatus(body: unknown): RelayIntentStatus {
  if (!body || typeof body !== 'object') {
    return {}
  }
  const raw = body as Record<string, unknown>
  const nested =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : null
  const source = nested ?? raw

  const status: RelayIntentStatus = {}
  if (typeof source.status === 'string') {
    status.status = source.status
  }
  if (typeof source.details === 'string') {
    status.details = source.details
  }
  const inTxHashes = asStringArray(source.inTxHashes)
  if (inTxHashes) {
    status.inTxHashes = inTxHashes
  }
  const txHashes = asStringArray(source.txHashes)
  if (txHashes) {
    status.txHashes = txHashes
  }
  if (typeof source.slot === 'number' && Number.isInteger(source.slot)) {
    status.slot = source.slot
  }
  const blockNumber = readBigInt(source.blockNumber)
  if (blockNumber !== undefined) {
    status.blockNumber = blockNumber
  }
  const gasUsed = readBigInt(source.gasUsed)
  if (gasUsed !== undefined) {
    status.gasUsed = gasUsed
  }
  return status
}

function readBigInt(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value)
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value)
  return undefined
}

export function isRelayTerminalFailure(status: string | undefined): boolean {
  return status === 'failure' || status === 'refund' || status === 'fallback'
}
