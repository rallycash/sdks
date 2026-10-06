import type { QuoteRequest } from './types.js'

export class SendorConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SendorConfigError'
  }
}

export class SendorNoQuoterError extends Error {
  readonly request: QuoteRequest

  constructor(request: QuoteRequest) {
    super(
      `no quote transport supports ${request.tokenIn.chainId}:${request.tokenIn.address} -> ${request.tokenOut.chainId}:${request.tokenOut.address}`,
    )
    this.name = 'SendorNoQuoterError'
    this.request = request
  }
}

export class SendorQuoteError extends Error {
  readonly errors: unknown[]

  constructor(errors: unknown[]) {
    super('all quote transports failed')
    this.name = 'SendorQuoteError'
    this.errors = errors
  }
}

export class SendorNoWalletError extends Error {
  constructor() {
    super('send requires a wallet transport')
    this.name = 'SendorNoWalletError'
  }
}

export class SendorNoChainError extends Error {
  constructor(chainId: number, vm: string) {
    super(`no chain transport registered for ${vm} chain ${chainId}`)
    this.name = 'SendorNoChainError'
  }
}

export class SendorWalletMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SendorWalletMismatchError'
  }
}

export class SendorTransportError extends Error {
  readonly source: string

  constructor(source: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'SendorTransportError'
    this.source = source
  }
}
