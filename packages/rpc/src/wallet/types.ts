export type Eip712TypeField = {
  name: string
  type: string
}

export type Eip712Value =
  | string
  | number
  | boolean
  | null
  | Eip712Value[]
  | { [key: string]: Eip712Value }

export type Eip712TypedData = {
  domain: {
    name: string
    version: string
    chainId: number
    verifyingContract: string
  }
  types: Record<string, readonly Eip712TypeField[]>
  primaryType: string
  message: Record<string, Eip712Value>
}

export type EvmPreparedTx = {
  vm: 'evm'
  chainId: number
  to: string
  data: string
  value?: bigint
}

export type EvmSignedTx = {
  vm: 'evm'
  chainId: number
  serialized: string
}

export type SvmPreparedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type SvmSignedTx = {
  vm: 'svm'
  chainId: number
  serialized: string
}

export type EvmSignTransaction = (tx: {
  to: string
  data?: string
  value?: bigint
  chainId: number
}) => Promise<{ serialized: string }>

export type EvmSignTypedData = (typedData: Eip712TypedData) => Promise<string>

export type SvmSignTransaction = (tx: {
  serialized: string
  chainId: number
}) => Promise<{ serialized: string }>

export type SvmSignMessage = (message: Uint8Array) => Promise<Uint8Array>

export type EvmWalletTransport = {
  address: string
  chainId: number
  vm: 'evm'
  signTransaction(prepared: EvmPreparedTx): Promise<EvmSignedTx>
  signTypedData(typedData: Eip712TypedData): Promise<string>
}

export type SvmWalletTransport = {
  address: string
  chainId: number
  vm: 'svm'
  signTransaction(prepared: SvmPreparedTx): Promise<SvmSignedTx>
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export class WalletTransportError extends Error {
  readonly code: 'config' | 'mismatch'

  constructor(code: 'config' | 'mismatch', message: string) {
    super(message)
    this.name = 'WalletTransportError'
    this.code = code
  }
}
