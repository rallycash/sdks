export class SendyConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SendyConfigError'
  }
}

export class SendyNotImplementedError extends Error {
  constructor(method: 'quote' | 'send') {
    super(`sendy.${method} is not implemented`)
    this.name = 'SendyNotImplementedError'
  }
}
