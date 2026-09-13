import type { QuoteRequest } from './types.js'

export class SendyConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SendyConfigError'
  }
}

export class SendyNoQuoterError extends Error {
  readonly request: QuoteRequest

  constructor(request: QuoteRequest) {
    super(
      `no quote transport supports ${request.tokenIn.chainId}:${request.tokenIn.address} -> ${request.tokenOut.chainId}:${request.tokenOut.address}`,
    )
    this.name = 'SendyNoQuoterError'
    this.request = request
  }
}

export class SendyQuoteError extends Error {
  readonly errors: unknown[]

  constructor(errors: unknown[]) {
    super('all quote transports failed')
    this.name = 'SendyQuoteError'
    this.errors = errors
  }
}

export class SendyNoWalletError extends Error {
  constructor() {
    super('send requires a wallet transport')
    this.name = 'SendyNoWalletError'
  }
}

export class SendyNoChainError extends Error {
  constructor(chainId: number, vm: string) {
    super(`no chain transport registered for ${vm} chain ${chainId}`)
    this.name = 'SendyNoChainError'
  }
}

export class SendyWalletMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SendyWalletMismatchError'
  }
}

export class SendyTransportError extends Error {
  readonly source: string

  constructor(source: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'SendyTransportError'
    this.source = source
  }
}
