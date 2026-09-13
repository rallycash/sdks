export type SendyEvmConfig = {
  chainId: number
  rpcUrl: string
}

export type SendySolanaConfig = {
  rpcUrl: string
}

export type SendyConfig = {
  evm?: SendyEvmConfig
  solana?: SendySolanaConfig
}

export type SendyQuoteInput = {
  tokenIn: string
  tokenOut: string
  amountIn: bigint
}

export type SendyQuote = {
  tokenIn: string
  tokenOut: string
  amountIn: bigint
  amountOut: bigint
}

export type SendySendInput = {
  tokenIn: string
  tokenOut: string
  amountIn: bigint
  minAmountOut: bigint
}

export type SendySendResult = {
  hash: string
}

export type Sendy = {
  quote(input: SendyQuoteInput): Promise<SendyQuote>
  send(input: SendySendInput): Promise<SendySendResult>
}
