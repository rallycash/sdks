import { SendorTransportError } from '../errors.js'
import type {
  Eip712TypeField,
  Eip712TypedData,
  Eip712Value,
  EvmPreparedSignature,
  EvmPreparedTx,
  PreparedTx,
  RelaySignaturePost,
} from '../types.js'
import { HYPERLIQUID_EXCHANGE_URL, HYPERLIQUID_PERPS_CHAIN_ID } from './hyperliquidPerps.js'

type RelayStepItem = {
  status?: string
  data?: {
    to?: string
    data?: string
    value?: string
    chainId?: number
    sign?: unknown
    post?: unknown
    action?: unknown
    nonce?: unknown
    eip712Types?: unknown
    eip712PrimaryType?: unknown
  }
}

type RelayStep = {
  id?: string
  kind?: string
  requestId?: string
  items?: RelayStepItem[]
}

export type RelayOriginPlan =
  | { kind: 'transaction'; prepared: EvmPreparedTx }
  | { kind: 'signatures'; steps: EvmPreparedSignature[] }

const ZERO_VERIFYING_CONTRACT = '0x0000000000000000000000000000000000000000'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readEip712Value(value: unknown): Eip712Value | undefined {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return value
  }
  if (typeof value === 'bigint') {
    return value.toString()
  }
  if (Array.isArray(value)) {
    const items: Eip712Value[] = []
    for (const entry of value) {
      const parsed = readEip712Value(entry)
      if (parsed === undefined) return undefined
      items.push(parsed)
    }
    return items
  }
  if (!isRecord(value)) return undefined
  const record: Record<string, Eip712Value> = {}
  for (const [key, entry] of Object.entries(value)) {
    const parsed = readEip712Value(entry)
    if (parsed === undefined) return undefined
    record[key] = parsed
  }
  return record
}

function readMessage(value: unknown): Record<string, Eip712Value> | null {
  const parsed = readEip712Value(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed
}

function readTypeFields(value: unknown): Record<string, Eip712TypeField[]> | null {
  if (!isRecord(value)) return null
  const types: Record<string, Eip712TypeField[]> = {}
  for (const [key, fields] of Object.entries(value)) {
    if (key === 'EIP712Domain') continue
    if (!Array.isArray(fields)) return null
    const parsed: Eip712TypeField[] = []
    for (const field of fields) {
      if (!isRecord(field) || typeof field.name !== 'string' || typeof field.type !== 'string') {
        return null
      }
      parsed.push({ name: field.name, type: field.type })
    }
    types[key] = parsed
  }
  return Object.keys(types).length > 0 ? types : null
}

function readDomain(
  value: unknown,
  fallbackChainId: number,
): Eip712TypedData['domain'] | null {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.version !== 'string') {
    return null
  }
  const chainId = typeof value.chainId === 'number' ? value.chainId : fallbackChainId
  const verifyingContract =
    typeof value.verifyingContract === 'string' ? value.verifyingContract : ZERO_VERIFYING_CONTRACT
  return { name: value.name, version: value.version, chainId, verifyingContract }
}

function readPost(value: unknown): RelaySignaturePost | null {
  if (!isRecord(value) || typeof value.endpoint !== 'string' || value.endpoint.length === 0) {
    return null
  }
  const method = typeof value.method === 'string' && value.method.length > 0 ? value.method : 'POST'
  const body = isRecord(value.body) ? value.body : {}
  return { endpoint: value.endpoint, method, body }
}

function isSendAssetPrimaryType(primaryType: string): boolean {
  return primaryType.toLowerCase().includes('sendasset')
}

function signatureChainIdHex(chainId: number): string {
  return `0x${chainId.toString(16)}`
}

export function extractRelayRequestId(steps: RelayStep[] | undefined): string | null {
  if (!steps) {
    return null
  }
  for (const step of steps) {
    if (step.requestId) {
      return step.requestId
    }
  }
  return null
}

function unsupportedSignature(stepId: string): SendorTransportError {
  return new SendorTransportError(
    'relay',
    `Relay route requires a signature step ("${stepId}") which self-drive does not support`,
  )
}

function signatureFromSign(
  step: RelayStep,
  item: RelayStepItem,
  originChainId: number,
): EvmPreparedSignature | null {
  if (!isRecord(item.data?.sign)) return null
  const sign = item.data.sign
  const primaryType = typeof sign.primaryType === 'string' ? sign.primaryType : ''
  const message = readMessage(sign.value ?? sign.message)
  const sendAsset =
    isSendAssetPrimaryType(primaryType) || message?.type === 'sendAsset'
  const nonceMapping =
    primaryType === 'NonceMapping' && originChainId === HYPERLIQUID_PERPS_CHAIN_ID
  if (!sendAsset && !nonceMapping) return null
  if (!primaryType || !message) return null

  const types = readTypeFields(sign.types)
  const domain = readDomain(sign.domain, originChainId)
  if (!types || !domain || !types[primaryType]) return null

  const post =
    readPost(item.data?.post) ??
    (sendAsset
      ? {
          endpoint: HYPERLIQUID_EXCHANGE_URL,
          method: 'POST',
          body: {
            action: message,
            nonce: typeof item.data?.nonce === 'number' ? item.data.nonce : message.nonce ?? 0,
          },
        }
      : null)
  if (!post) return null

  return {
    vm: 'evm',
    kind: 'signature',
    chainId: domain.chainId,
    id: step.id ?? (sendAsset ? 'sendAsset' : 'authorize'),
    typedData: { domain, types, primaryType, message },
    post,
    signatureFormat: sendAsset ? 'hyperliquid' : 'relay',
  }
}

function signatureFromSendAssetAction(
  step: RelayStep,
  item: RelayStepItem,
  originChainId: number,
): EvmPreparedSignature | null {
  if (!isRecord(item.data?.action)) return null
  const action = item.data.action
  if (action.type !== 'sendAsset' || !isRecord(action.parameters)) return null
  const primaryType =
    typeof item.data?.eip712PrimaryType === 'string' ? item.data.eip712PrimaryType : ''
  const types = readTypeFields(item.data?.eip712Types)
  if (!primaryType || !types || !types[primaryType]) return null

  const parameters = readMessage(action.parameters)
  if (!parameters) return null
  const chainId =
    typeof item.data?.chainId === 'number' ? item.data.chainId : originChainId
  const message: Record<string, Eip712Value> = {
    ...parameters,
    type: 'sendAsset',
    signatureChainId: signatureChainIdHex(chainId),
  }
  const nonce =
    typeof item.data?.nonce === 'number'
      ? item.data.nonce
      : typeof parameters.nonce === 'number'
        ? parameters.nonce
        : 0
  const post = readPost(item.data?.post) ?? {
    endpoint: HYPERLIQUID_EXCHANGE_URL,
    method: 'POST',
    body: { action: message, nonce },
  }

  return {
    vm: 'evm',
    kind: 'signature',
    chainId,
    id: step.id ?? 'sendAsset',
    typedData: {
      domain: {
        name: 'HyperliquidSignTransaction',
        version: '1',
        chainId,
        verifyingContract: ZERO_VERIFYING_CONTRACT,
      },
      types,
      primaryType,
      message,
    },
    post,
    signatureFormat: 'hyperliquid',
  }
}

export function extractRelayOriginPlan(
  steps: RelayStep[] | undefined,
  originChainId: number,
): RelayOriginPlan {
  const signatures: EvmPreparedSignature[] = []

  for (const step of steps ?? []) {
    if (step.kind === 'signature') {
      for (const item of step.items ?? []) {
        if (item.status === 'complete' || !item.data?.sign) continue
        const signature = signatureFromSign(step, item, originChainId)
        if (!signature) {
          throw unsupportedSignature(step.id ?? 'unknown')
        }
        signatures.push(signature)
      }
      continue
    }

    for (const item of step.items ?? []) {
      if (item.status === 'complete') continue
      const signature = signatureFromSendAssetAction(step, item, originChainId)
      if (signature) signatures.push(signature)
    }
  }

  if (signatures.length > 0) {
    return { kind: 'signatures', steps: signatures }
  }

  return { kind: 'transaction', prepared: extractTransactionDeposit(steps, originChainId) }
}

function extractTransactionDeposit(
  steps: RelayStep[] | undefined,
  originChainId: number,
): EvmPreparedTx {
  const txSteps: EvmPreparedTx[] = []

  for (const step of steps ?? []) {
    if (step.kind === 'signature') {
      const hasPendingSignature = (step.items ?? []).some(
        (item) => item.status !== 'complete' && item.data?.sign,
      )
      if (hasPendingSignature) {
        throw unsupportedSignature(step.id ?? 'unknown')
      }
      continue
    }

    for (const item of step.items ?? []) {
      const to = item.data?.to
      const data = item.data?.data
      const stepChainId =
        typeof item.data?.chainId === 'number' ? item.data.chainId : originChainId
      if (!to || !data || stepChainId !== originChainId) {
        continue
      }

      const prepared: EvmPreparedTx = {
        vm: 'evm',
        chainId: stepChainId,
        to,
        data,
      }
      if (typeof item.data?.value === 'string' && item.data.value !== '0') {
        prepared.value = BigInt(item.data.value)
      }
      txSteps.push(prepared)
    }
  }

  const deposit = txSteps[txSteps.length - 1]
  if (!deposit) {
    throw new SendorTransportError(
      'relay',
      `Relay quote has no origin-chain (chainId=${originChainId}) transaction step`,
    )
  }
  return deposit
}

export function extractRelayOriginDeposit(
  steps: RelayStep[] | undefined,
  originChainId: number,
): PreparedTx {
  const plan = extractRelayOriginPlan(steps, originChainId)
  if (plan.kind === 'signatures') {
    const signature = plan.steps[plan.steps.length - 1]
    if (!signature) {
      throw new SendorTransportError(
        'relay',
        `Relay quote has no origin-chain (chainId=${originChainId}) transaction step`,
      )
    }
    return signature
  }
  return plan.prepared
}
