import { SendorTransportError } from '../errors.js'
import type { EvmPreparedTx } from '../types.js'

type RelayStepItem = {
  status?: string
  data?: {
    to?: string
    data?: string
    value?: string
    chainId?: number
    sign?: unknown
  }
}

type RelayStep = {
  id?: string
  kind?: string
  requestId?: string
  items?: RelayStepItem[]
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

export function extractRelayOriginDeposit(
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
        throw new SendorTransportError(
          'relay',
          `Relay route requires a signature step ("${step.id ?? 'unknown'}") which self-drive does not support`,
        )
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
