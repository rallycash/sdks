export type RelayIntentStatus = {
  status?: string
  details?: string
  inTxHashes?: string[]
  txHashes?: string[]
  slot?: number
  blockNumber?: bigint
  gasUsed?: bigint
}

function readTxHash(entry: unknown): string | null {
  if (typeof entry === 'string' && entry.length > 0) {
    return entry
  }
  if (!entry || typeof entry !== 'object') {
    return null
  }
  const record = entry as Record<string, unknown>
  for (const key of ['txHash', 'hash', 'signature'] as const) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return null
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const hashes = value.map(readTxHash).filter((hash): hash is string => !!hash)
  return hashes.length > 0 ? hashes : undefined
}

function readSlot(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value)
  }
  return undefined
}

function slotFromEntries(value: unknown): number | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue
    }
    const slot = readSlot((entry as { slot?: unknown }).slot)
    if (slot !== undefined) {
      return slot
    }
  }
  return undefined
}

function outTxEntries(source: Record<string, unknown>): unknown[] {
  const entries: unknown[] = []
  if (Array.isArray(source.outTxs)) {
    entries.push(...source.outTxs)
  }
  if (!Array.isArray(source.requests)) {
    return entries
  }
  for (const request of source.requests) {
    if (!request || typeof request !== 'object') {
      continue
    }
    const record = request as Record<string, unknown>
    if (Array.isArray(record.outTxs)) {
      entries.push(...record.outTxs)
    }
    const data =
      record.data && typeof record.data === 'object'
        ? (record.data as Record<string, unknown>)
        : null
    if (Array.isArray(data?.outTxs)) {
      entries.push(...data.outTxs)
    }
  }
  return entries
}

export function parseRelayIntentStatus(body: unknown): RelayIntentStatus {
  if (!body || typeof body !== 'object') {
    return {}
  }
  const raw = body as Record<string, unknown>
  const nested =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : null
  const source = nested ?? raw
  const outTxs = [...outTxEntries(source), ...(source === raw ? [] : outTxEntries(raw))]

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
  const txHashes =
    asStringArray(source.destinationTxHashes) ??
    asStringArray(source.txHashes) ??
    asStringArray(outTxs)
  if (txHashes) {
    status.txHashes = txHashes
  }
  const slot =
    readSlot(source.slot) ??
    slotFromEntries(source.destinationTxHashes) ??
    slotFromEntries(source.txHashes) ??
    slotFromEntries(outTxs)
  if (slot !== undefined) {
    status.slot = slot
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

export function isRelayTerminalSuccess(status: string | undefined): boolean {
  return status === 'success'
}
