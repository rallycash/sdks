import { withRpcFallback, type RpcProvider } from '@rallycash/rpc'
import { createPublicClient, erc20Abi, http, isAddress } from 'viem'
import { SendorConfigError, SendorTransportError, TransactionTimeout } from '../errors.js'
import type {
  ChainTransport,
  SignedTx,
  Submitted,
  TransactionPollOptions,
  TxReceipt,
  WaitForTransactionOptions,
} from '../types.js'

const DEFAULT_RECEIPT_POLL_INTERVAL_MS = 200
const DEFAULT_RECEIPT_POLL_MAX_INTERVAL_MS = 4_000
const EVM_RPC_TIMEOUT_MS = 12_000

export function createEvmChainTransport(input: {
  chainId: number
  rpcUrls: readonly string[]
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}): ChainTransport & { rpcUrls: readonly string[] } {
  if (input.chainId <= 0) {
    throw new SendorConfigError('createEvmChainTransport requires a positive chainId')
  }
  if (!input.rpcUrls.some((url) => url.trim())) {
    throw new SendorConfigError('createEvmChainTransport requires rpcUrls')
  }

  const rpcUrls = input.rpcUrls
  const sleep = input.sleep ?? defaultSleep
  const now = input.now ?? Date.now
  const createClient = (rpcUrl: string, provider: RpcProvider) =>
    createPublicClient({
      transport: http(rpcUrl, {
        retryCount: 0,
        // viem ignores its timeout signal when fetchOptions.signal is set.
        timeout: 0,
        fetchOptions: { signal: evmRpcSignal(provider) },
      }),
    })

  const readReceipt = (hash: `0x${string}`) =>
    withRpcFallback(
      (client) => client.getTransactionReceipt({ hash }),
      {
        rpcUrls,
        mode: 'race',
        operation: 'evm.getTransactionReceipt',
        createClient,
      },
    )

  const readGasLimit = async (hash: `0x${string}`): Promise<bigint | undefined> => {
    try {
      const transaction = await withRpcFallback(
        (client) => client.getTransaction({ hash }),
        {
          rpcUrls,
          mode: 'sequential',
          operation: 'evm.getTransaction',
          createClient,
        },
      )
      return transaction.gas
    } catch {
      return undefined
    }
  }

  const readGasLimitWithinDeadline = async (
    hash: `0x${string}`,
    deadline: number | null,
    now: () => number,
    txHash: string,
    lastError: unknown,
  ): Promise<bigint | undefined> => {
    if (pastDeadline(deadline, now)) return undefined
    try {
      return await withDeadline(
        readGasLimit(hash),
        deadline,
        now,
        () => new TransactionTimeout(txHash, lastError),
      )
    } catch (error) {
      if (TransactionTimeout.matchesError(error)) return undefined
      throw error
    }
  }

  const sendTransaction = async (signed: SignedTx): Promise<Submitted> => {
    if (signed.vm !== 'evm') {
      throw new SendorTransportError('evm', `evm chain cannot send ${signed.vm} transaction`)
    }
    if (signed.chainId !== input.chainId) {
      throw new SendorTransportError(
        'evm',
        `signed chain ${signed.chainId} does not match chain ${input.chainId}`,
      )
    }
    if (!signed.serialized.trim()) {
      throw new SendorTransportError('evm', 'signed transaction is empty')
    }
    const hash = await withRpcFallback(
      (client) =>
        client.sendRawTransaction({
          serializedTransaction: signed.serialized as `0x${string}`,
        }),
      {
        rpcUrls,
        mode: 'race',
        operation: 'evm.sendRawTransaction',
        createClient,
      },
    )
    return { hash, landing: null }
  }

  return {
    chainId: input.chainId,
    vm: 'evm',
    rpcUrls,
    async prepareSend(prepared) {
      return { prepared, submit: sendTransaction }
    },
    async readTokenBalance(input) {
      if (!isAddress(input.walletAddress)) {
        throw new SendorTransportError('evm', 'wallet address is not an EVM address')
      }
      const walletAddress = input.walletAddress
      if (isNativeSwapToken(input.tokenAddress)) {
        return withRpcFallback(
          (client) =>
            client.getBalance({
              address: walletAddress,
              blockNumber: input.blockNumber,
            }),
          {
            rpcUrls,
            mode: 'sequential',
            operation: 'evm.getBalance',
            createClient,
          },
        )
      }
      if (!isAddress(input.tokenAddress)) {
        throw new SendorTransportError('evm', 'token address is not an EVM address')
      }
      const tokenAddress = input.tokenAddress
      return withRpcFallback(
        (client) =>
          client.readContract({
            address: tokenAddress,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [walletAddress],
            blockNumber: input.blockNumber,
          }),
        {
          rpcUrls,
          mode: 'sequential',
          operation: 'evm.balanceOf',
          createClient,
        },
      )
    },
    async waitForTransaction(
      hash: string,
      options?: WaitForTransactionOptions,
    ): Promise<TxReceipt> {
      const { intervalMs: startIntervalMs, maxIntervalMs } = receiptPollBounds(options?.poll)
      const deadline = receiptDeadline(options?.timeout, now)
      const txHash = hash as `0x${string}`
      let intervalMs = startIntervalMs
      let lastError: unknown

      for (;;) {
        if (pastDeadline(deadline, now)) throw new TransactionTimeout(hash, lastError)
        try {
          const receipt = await withDeadline(
            readReceipt(txHash),
            deadline,
            now,
            () => new TransactionTimeout(hash, lastError),
          )
          const gasLimit = await readGasLimitWithinDeadline(txHash, deadline, now, hash, lastError)
          const revertReason = optionalStringField(receipt, 'revertReason')
          return {
            chainType: 'evm',
            hash: receipt.transactionHash,
            chainId: input.chainId,
            status: receipt.status,
            blockNumber: receipt.blockNumber,
            gasUsed: receipt.gasUsed,
            ...(gasLimit !== undefined ? { gasLimit } : {}),
            ...(revertReason !== undefined ? { revertReason } : {}),
            logs: receipt.logs ?? [],
          }
        } catch (error) {
          if (TransactionTimeout.matchesError(error)) throw error
          lastError = error
        }
        if (pastDeadline(deadline, now)) throw new TransactionTimeout(hash, lastError)
        const remaining = deadline == null ? intervalMs : deadline - now()
        if (remaining <= 0) throw new TransactionTimeout(hash, lastError)
        await sleep(Math.min(intervalMs, remaining))
        intervalMs = Math.min(intervalMs * 2, maxIntervalMs)
      }
    },
  }
}

const NATIVE_SWAP_TOKENS = new Set([
  '0x0000000000000000000000000000000000000000',
  '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
])

function isNativeSwapToken(address: string): boolean {
  return NATIVE_SWAP_TOKENS.has(address.toLowerCase())
}

function optionalStringField(value: object, key: string): string | undefined {
  if (Array.isArray(value)) return undefined
  const match = Object.entries(value).find(([entryKey]) => entryKey === key)
  const field = match?.[1]
  return typeof field === 'string' && field.trim() ? field : undefined
}

function evmRpcSignal(provider: RpcProvider): AbortSignal {
  const timeout = AbortSignal.timeout(EVM_RPC_TIMEOUT_MS)
  if (!provider.signal) return timeout
  return AbortSignal.any([provider.signal, timeout])
}

function receiptPollBounds(poll: TransactionPollOptions | undefined): {
  intervalMs: number
  maxIntervalMs: number
} {
  const maxIntervalMs = positiveMs(poll?.maxIntervalMs, DEFAULT_RECEIPT_POLL_MAX_INTERVAL_MS)
  const intervalMs = Math.min(
    positiveMs(poll?.intervalMs, DEFAULT_RECEIPT_POLL_INTERVAL_MS),
    maxIntervalMs,
  )
  return { intervalMs, maxIntervalMs }
}

function positiveMs(value: number | undefined, fallback: number): number {
  if (value == null || !Number.isFinite(value) || value <= 0) return fallback
  return value
}

function receiptDeadline(timeout: number | undefined, now: () => number): number | null {
  if (timeout == null || !Number.isFinite(timeout) || timeout < 0) return null
  return now() + timeout
}

function pastDeadline(deadline: number | null, now: () => number): boolean {
  return deadline != null && now() >= deadline
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function withDeadline<T>(
  work: Promise<T>,
  deadline: number | null,
  now: () => number,
  timeoutError: () => TransactionTimeout,
): Promise<T> {
  if (deadline == null) return work
  const remaining = deadline - now()
  if (remaining <= 0) throw timeoutError()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(timeoutError())
        }, remaining)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
