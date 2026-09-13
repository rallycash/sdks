import { SendyConfigError, SendyNotImplementedError } from './errors.js'
import type { Sendy, SendyConfig } from './types.js'

export function createSendy(config: SendyConfig): Sendy {
  if (!config.evm && !config.solana) {
    throw new SendyConfigError('createSendy requires evm and/or solana config')
  }

  return {
    async quote() {
      throw new SendyNotImplementedError('quote')
    },
    async send() {
      throw new SendyNotImplementedError('send')
    },
  }
}
