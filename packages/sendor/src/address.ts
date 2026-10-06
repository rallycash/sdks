const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/

export function isEvmAddress(address: string): boolean {
  return EVM_ADDRESS.test(address)
}

export function inferVm(address: string): 'evm' | 'svm' {
  return isEvmAddress(address) ? 'evm' : 'svm'
}
