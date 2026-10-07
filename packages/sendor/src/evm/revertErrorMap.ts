export type RevertFailureCode =
  | 'SLIPPAGE_EXCEEDED'
  | 'INSUFFICIENT_IN_AMOUNT'
  | 'TOKEN_NOT_TRADEABLE'

export type RevertErrorInfo = {
  name: string
  description: string
  failureCode?: RevertFailureCode
  userFriendlyDescription?: string
}

export const REVERT_ERROR_MAP: Record<string, RevertErrorInfo> = {
  // Universal Router errors: https://www.codeslaw.app/contracts/ethereum/0xef1c6e67703c7bd7107eed8303fbe6ec2554bf6b?tab=abi
  '0xa3281672': {
    name: 'BalanceTooLow',
    description: 'Balance too low for operation',
  },
  '0x6f5ffb7e': {
    name: 'ContractLocked',
    description: 'Contract is locked',
  },
  '0x3351b260': {
    name: 'DeltaNotNegative',
    description: 'Delta is not negative for currency',
  },
  '0x4c085bf1': {
    name: 'DeltaNotPositive',
    description: 'Delta is not positive for currency',
  },
  '0x1231ae40': {
    name: 'ETHNotAccepted',
    description: 'ETH not accepted',
  },
  '0x2c4029e9': {
    name: 'ExecutionFailed',
    description: 'Command execution failed',
  },
  '0xe7002877': {
    name: 'FromAddressIsNotOwner',
    description: 'From address is not the owner',
  },
  '0xaaad13f7': {
    name: 'InputLengthMismatch',
    description: 'Input length mismatch',
  },
  '0xf4d678b8': {
    name: 'InsufficientBalance',
    description: 'Insufficient balance',
  },
  '0x6a12f104': {
    name: 'InsufficientETH',
    description: 'Insufficient ETH balance for swap',
    failureCode: 'SLIPPAGE_EXCEEDED',
  },
  '0x675cae38': {
    name: 'InsufficientToken',
    description: 'Insufficient token balance for swap',
    failureCode: 'SLIPPAGE_EXCEEDED',
  },
  '0xf801e525': {
    name: 'InvalidAction',
    description: 'Invalid action',
  },
  '0xdeaa01e6': {
    name: 'InvalidBips',
    description: 'Invalid basis points value',
  },
  '0xd76a1e9e': {
    name: 'InvalidCommandType',
    description: 'Invalid command type',
  },
  '0x38bbd576': {
    name: 'InvalidEthSender',
    description: 'Invalid ETH sender',
  },
  '0x20db8267': {
    name: 'InvalidPath',
    description: 'Invalid swap path',
  },
  '0x7b9c8916': {
    name: 'InvalidReserves',
    description: 'Invalid reserves',
  },
  '0xbb25d4c5': {
    name: 'NotAuthorizedForToken',
    description: 'Not authorized for token',
  },
  '0x5d1d0f9f': {
    name: 'OnlyMintAllowed',
    description: 'Only mint operations allowed',
  },
  '0x3b99b53d': {
    name: 'SliceOutOfBounds',
    description: 'Slice out of bounds',
  },
  '0x5bf6f916': {
    name: 'TransactionDeadlinePassed',
    description: 'Transaction deadline has passed',
  },
  '0xc4bd89a9': {
    name: 'UnsafeCast',
    description: 'Unsafe cast operation',
  },
  '0x5cda29d7': {
    name: 'UnsupportedAction',
    description: 'Unsupported action',
  },
  '0xae52ad0c': {
    name: 'V2InvalidPath',
    description: 'V2 invalid swap path',
  },
  '0x849eaf98': {
    name: 'V2TooLittleReceived',
    description: 'V2 swap received less than minimum',
  },
  '0x8ab0bc16': {
    name: 'V2TooMuchRequested',
    description: 'V2 swap requested more than maximum',
  },
  '0xd4e0248e': {
    name: 'V3InvalidAmountOut',
    description: 'V3 invalid amount out',
  },
  '0x32b13d91': {
    name: 'V3InvalidCaller',
    description: 'V3 invalid caller',
  },
  '0x316cf0eb': {
    name: 'V3InvalidSwap',
    description: 'V3 invalid swap',
  },
  '0x39d35496': {
    name: 'V3TooLittleReceived',
    description: 'V3 swap received less than minimum',
  },
  '0x739dbe52': {
    name: 'V3TooMuchRequested',
    description: 'V3 swap requested more than maximum',
  },
  '0x8b063d73': {
    name: 'V4TooLittleReceived',
    description: 'V4 swap received less than minimum',
  },
  '0x12bacdd3': {
    name: 'V4TooMuchRequested',
    description: 'V4 swap requested more than maximum',
  },

  // BaseSettler errors
  '0x01da1572': {
    name: 'InvalidOffset',
    description: 'Invalid offset in settler action encoding',
  },
  '0x82d5d76a': {
    name: 'InvalidTarget',
    description: 'Invalid target contract in settler action',
  },
  '0xfb772a88': {
    name: 'ZeroSellAmount',
    description:
      'An intermediate swap leg returned zero tokens to the settler, likely due to price movement between quote and execution',
  },

  // ZoraV4CoinHook errors: https://www.codeslaw.app/contracts/base/0xc8d077444625eb300a427a6dfb2b1dbf9b159040?tab=abi
  '0x9996b315': {
    name: 'AddressEmptyCode',
    description: 'Target address has no code',
  },
  '0xcd786059': {
    name: 'AddressInsufficientBalance',
    description: 'Account has insufficient balance',
  },
  '0x66bf0459': {
    name: 'CannotMintZeroLiquidity',
    description: 'Cannot mint zero liquidity',
  },
  '0xf403a662': {
    name: 'CoinVersionLookupCannotBeZeroAddress',
    description: 'Coin version lookup cannot be zero address',
  },
  '0x6d963f88': {
    name: 'EthTransferFailed',
    description: 'ETH transfer failed',
  },
  '0x1425ea42': { name: 'FailedInnerCall', description: 'Inner call failed' },
  '0x0a85dc29': {
    name: 'HookNotImplemented',
    description: 'Hook not implemented',
  },
  '0xc426334a': {
    name: 'InvalidCallbackId',
    description: 'Invalid callback ID',
  },
  '0xf8354830': {
    name: 'InvalidNewHook',
    description: 'Invalid new hook address',
  },
  '0x6a5a3d82': {
    name: 'InvalidTickRangeMisordered',
    description: 'Tick range is misordered',
  },
  '0x994eb1a4': {
    name: 'NoCoinForHook',
    description: 'No coin registered for this hook/pool',
  },
  '0xfb9d975f': {
    name: 'NotACoin',
    description: 'Address is not a registered coin',
  },
  '0xae18210a': {
    name: 'NotPoolManager',
    description: 'Caller is not the pool manager',
  },
  '0xfbcc7158': {
    name: 'OnlyCoin',
    description: 'Only the coin contract can call this',
  },
  '0xcee56a68': {
    name: 'PathMustHaveAtLeastOneStep',
    description: 'Swap path must have at least one step',
  },
  '0x93dafdf1': { name: 'SafeCastOverflow', description: 'Safe cast overflow' },
  '0x5274afe7': {
    name: 'SafeERC20FailedOperation',
    description: 'ERC20 operation failed',
  },
  '0xef669588': {
    name: 'UpgradeGateCannotBeZeroAddress',
    description: 'Upgrade gate cannot be zero address',
  },
  '0xabeba345': {
    name: 'UpgradePathNotRegistered',
    description: 'Upgrade path not registered',
  },

  // Permit2 errors: https://www.codeslaw.app/contracts/base/0x000000000022d473030f116ddee9f6b43ac78ba3?tab=abi
  '0xd81b2f2e': {
    name: 'AllowanceExpired',
    description: 'Permit2 allowance has expired',
  },
  '0x24d35a26': {
    name: 'ExcessiveInvalidation',
    description: 'Excessive nonce invalidation',
  },
  '0xf96fb071': {
    name: 'InsufficientAllowance',
    description: 'Insufficient Permit2 allowance',
  },
  '0x3728b83d': {
    name: 'InvalidAmount',
    description: 'Invalid amount exceeds max',
  },
  '0xb0669cbc': {
    name: 'InvalidContractSignature',
    description: 'Invalid contract signature',
  },
  '0x756688fe': {
    name: 'InvalidNonce',
    description: 'Permit2 nonce is invalid',
  },
  '0x8baa579f': {
    name: 'InvalidSignature',
    description: 'Invalid signature',
  },
  '0x4be6321b': {
    name: 'InvalidSignatureLength',
    description: 'Invalid signature length',
  },
  '0x815e1d64': {
    name: 'InvalidSigner',
    description: 'Invalid signer',
  },
  '0xff633a38': {
    name: 'LengthMismatch',
    description: 'Array length mismatch',
  },
  '0xcd21db4f': {
    name: 'SignatureExpired',
    description: 'Signature has expired',
  },

  // Pool Manager errors: https://www.codeslaw.app/contracts/ethereum/0x000000000004444c5dc75cb358380d2e3de08a90?tab=abi
  '0x5090d6c6': {
    name: 'AlreadyUnlocked',
    description: 'Pool manager is already unlocked',
  },
  '0x6e6c9830': {
    name: 'CurrenciesOutOfOrderOrEqual',
    description: 'Currencies are out of order or equal',
  },
  '0x5212cba1': {
    name: 'CurrencyNotSettled',
    description: 'Currency not settled',
  },
  '0x0d89438e': {
    name: 'DelegateCallNotAllowed',
    description: 'Delegate call not allowed',
  },
  '0x48f5c3ed': {
    name: 'InvalidCaller',
    description: 'Invalid caller',
  },
  '0x54e3ca0d': {
    name: 'ManagerLocked',
    description: 'Pool manager is locked',
  },
  '0xbda73abf': {
    name: 'MustClearExactPositiveDelta',
    description: 'Must clear exact positive delta',
  },
  '0xb0ec849e': {
    name: 'NonzeroNativeValue',
    description: 'Nonzero native value not allowed',
  },
  '0x486aa307': {
    name: 'PoolNotInitialized',
    description: 'Pool not initialized',
  },
  '0xc79e5948': {
    name: 'ProtocolFeeCurrencySynced',
    description: 'Protocol fee currency synced',
  },
  '0xa7abe2f7': {
    name: 'ProtocolFeeTooLarge',
    description: 'Protocol fee too large',
  },
  '0xbe8b8507': {
    name: 'SwapAmountCannotBeZero',
    description: 'Swap amount cannot be zero',
  },
  '0xb70024f8': {
    name: 'TickSpacingTooLarge',
    description: 'Tick spacing too large',
  },
  '0xe9e90588': {
    name: 'TickSpacingTooSmall',
    description: 'Tick spacing too small',
  },
  '0x30d21641': {
    name: 'UnauthorizedDynamicLPFeeUpdate',
    description: 'Unauthorized dynamic LP fee update',
  },

  // ClankerHookStaticFeeV2 errors: https://www.codeslaw.app/contracts/base/0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc?tab=abi
  '0x3cb6e333': {
    name: 'ClankerFeeTooHigh',
    description: 'Clanker fee exceeds maximum',
  },
  '0xf4a44333': {
    name: 'ETHPoolNotAllowed',
    description: 'ETH pool not allowed',
  },
  '0x678a240e': {
    name: 'MevModuleEnabled',
    description: 'MEV module is enabled',
  },
  '0x907df168': {
    name: 'MevModuleNotOperational',
    description: 'MEV module is not operational',
  },
  '0x0c6d42ae': {
    name: 'OnlyFactory',
    description: 'Caller is not the factory',
  },
  '0xdc8e26b5': {
    name: 'OnlyFactoryPoolsCanHaveExtensions',
    description: 'Only factory pools can have extensions',
  },
  '0xf8d8ab0e': {
    name: 'OnlyThis',
    description: 'Caller is not this contract',
  },
  '0xb2bb455f': {
    name: 'PairedFeeTooHigh',
    description: 'Paired fee exceeds maximum',
  },
  '0xa32868e0': {
    name: 'PastCreationTimestamp',
    description: 'Creation timestamp is in the past',
  },
  '0xcb5fe3ca': {
    name: 'PoolExtensionNotEnabled',
    description: 'Pool extension is not enabled',
  },
  '0x82b42900': {
    name: 'Unauthorized',
    description: 'Unauthorized',
  },
  '0x4a58ec19': {
    name: 'UnsupportedInitializePath',
    description: 'Unsupported initialize path',
  },
  '0x60456f43': {
    name: 'WethCannotBeClanker',
    description: 'WETH cannot be the Clanker token',
  },

  // ClankerSniperAuctionV2 errors: https://www.codeslaw.app/contracts/base/0xebb25bb797d82cb78e1bc70406b13233c0854413?tab=abi
  '0x9a985090': {
    name: 'GasSignalNegative',
    description: 'Gas signal is negative',
    failureCode: 'TOKEN_NOT_TRADEABLE',
    userFriendlyDescription: 'Sniper auction in progress',
  },
  '0xd7bf71df': {
    name: 'NotAuctionBlock',
    description: 'Not an auction block',
    failureCode: 'TOKEN_NOT_TRADEABLE',
    userFriendlyDescription: 'Sniper auction in progress',
  },
  '0x47030148': {
    name: 'OnlyClankerHookV2',
    description: 'Caller is not ClankerHookV2',
  },
  '0x5a91834f': {
    name: 'OnlyHook',
    description: 'Caller is not the hook',
  },
  '0x1e4fbdf7': {
    name: 'OwnableInvalidOwner',
    description: 'Invalid owner address',
  },
  '0x118cdaa7': {
    name: 'OwnableUnauthorizedAccount',
    description: 'Unauthorized account',
  },
  '0x7983c051': {
    name: 'PoolAlreadyInitialized',
    description: 'Pool already initialized',
  },
  '0x2e136745': {
    name: 'PoolLocked',
    description: 'Pool is locked',
  },
  '0x3ee5aeb5': {
    name: 'ReentrancyGuardReentrantCall',
    description: 'Reentrancy guard reentrant call',
  },
  '0x6c775441': {
    name: 'SameSecondAsDeployment',
    description: 'Same second as deployment',
  },
  '0x0f54c6aa': {
    name: 'StartingFeeGreaterThanMaxLpFee',
    description: 'Starting fee exceeds maximum LP fee',
  },
  '0x11ce4d92': {
    name: 'StartingFeeMustBeGreaterThanEndingFee',
    description: 'Starting fee must be greater than ending fee',
  },
  '0x14b97fbc': {
    name: 'StartingFeeMustBeGreaterThanZero',
    description: 'Starting fee must be greater than zero',
  },
  '0xfdc767f7': {
    name: 'TimeDecayLongerThanMaxMevDelay',
    description: 'Time decay longer than max MEV delay',
  },
  '0x401a4b7c': {
    name: 'TimeDecayMustBeGreaterThanZero',
    description: 'Time decay must be greater than zero',
  },

  // Allowance Holder / Settler errors: https://github.com/0xProject/0x-settler
  '0x97a6f3b9': {
    name: 'TooMuchSlippage',
    description: 'Slippage limit exceeded - received less than minimum expected',
    failureCode: 'SLIPPAGE_EXCEEDED',
  },
  '0x3c74eed6': {
    name: 'ActionInvalid',
    description: 'Unrecognized action in settler actions encoding',
  },
  '0xd3b1276d': {
    name: 'UnknownForkId',
    description: 'UniswapV3 fork ID not recognized for this chain',
  },
  '0x7939f424': {
    name: 'TransferFromFailed',
    description: 'ERC20 transferFrom operation failed',
  },
  '0x90b8ec18': {
    name: 'TransferFailed',
    description: 'ERC20 transfer operation failed',
  },
}

// Known require() revert reason strings (Error(string) selector: 0x08c379a0)
// These come from old-style Solidity require(condition, "message") reverts
export const REVERT_STRING_MAP: Record<string, RevertErrorInfo> = {
  'ERC20: transfer amount exceeds balance': {
    name: 'InsufficientBalance',
    description: 'Token transfer amount exceeds balance',
    failureCode: 'INSUFFICIENT_IN_AMOUNT',
    userFriendlyDescription: 'Insufficient token balance',
  },
  'ERC20: transfer from the zero address': {
    name: 'TransferFromZeroAddress',
    description: 'Transfer from the zero address',
  },
  'ERC20: transfer to the zero address': {
    name: 'TransferToZeroAddress',
    description: 'Transfer to the zero address',
  },
  'ERC20: insufficient allowance': {
    name: 'InsufficientAllowance',
    description: 'Insufficient token allowance',
    failureCode: 'INSUFFICIENT_IN_AMOUNT',
    userFriendlyDescription: 'Insufficient token allowance',
  },
}
