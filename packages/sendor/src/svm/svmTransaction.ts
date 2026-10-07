export type SvmTokenBalance = {
  mint?: string
  owner?: string
  uiTokenAmount?: { amount?: string }
}

export type SvmAccountKey = {
  pubkey?: string
}

export type SvmParsedTransaction = {
  meta?: {
    fee?: number
    err?: unknown
    logMessages?: readonly string[]
    preBalances?: readonly number[]
    postBalances?: readonly number[]
    preTokenBalances?: readonly SvmTokenBalance[]
    postTokenBalances?: readonly SvmTokenBalance[]
  }
  transaction?: {
    message?: {
      accountKeys?: readonly SvmAccountKey[]
    }
  }
}
