import { encodeAbiParameters, type AbiParameter, type Hex } from 'viem'

export enum CommandType {
  V3_SWAP_EXACT_IN = 0x00,
  PERMIT2_TRANSFER_FROM = 0x02,
  SWEEP = 0x04,
  V2_SWAP_EXACT_IN = 0x08,
  WRAP_ETH = 0x0b,
  UNWRAP_WETH = 0x0c,
  V4_SWAP = 0x10,
}

export enum V4Actions {
  SWAP_EXACT_IN_SINGLE = 0x06,
  SWAP_EXACT_IN = 0x07,
  SETTLE = 0x0b,
  SETTLE_ALL = 0x0c,
  TAKE = 0x0e,
}

const ALLOW_REVERT_FLAG = 0x80

const POOL_KEY_STRUCT: AbiParameter = {
  type: 'tuple',
  name: 'poolKey',
  components: [
    { type: 'address', name: 'currency0' },
    { type: 'address', name: 'currency1' },
    { type: 'uint24', name: 'fee' },
    { type: 'int24', name: 'tickSpacing' },
    { type: 'address', name: 'hooks' },
  ],
}

const PATH_KEY_STRUCT: AbiParameter = {
  type: 'tuple',
  name: 'pathKey',
  components: [
    { type: 'address', name: 'intermediateCurrency' },
    { type: 'uint256', name: 'fee' },
    { type: 'int24', name: 'tickSpacing' },
    { type: 'address', name: 'hooks' },
    { type: 'bytes', name: 'hookData' },
  ],
}

const SWAP_EXACT_IN_SINGLE_STRUCT: AbiParameter = {
  type: 'tuple',
  components: [
    POOL_KEY_STRUCT,
    { type: 'bool', name: 'zeroForOne' },
    { type: 'uint128', name: 'amountIn' },
    { type: 'uint128', name: 'amountOutMinimum' },
    { type: 'bytes', name: 'hookData' },
  ],
}

const SWAP_EXACT_IN_STRUCT: AbiParameter = {
  type: 'tuple',
  components: [
    { type: 'address', name: 'currencyIn' },
    {
      type: 'tuple[]',
      name: 'path',
      components: [...(PATH_KEY_STRUCT as { components: readonly AbiParameter[] }).components],
    },
    { type: 'uint128', name: 'amountIn' },
    { type: 'uint128', name: 'amountOutMinimum' },
  ],
}

const COMMAND_ABI_PARAMS: Record<number, readonly AbiParameter[]> = {
  [CommandType.PERMIT2_TRANSFER_FROM]: [
    { type: 'address' },
    { type: 'address' },
    { type: 'uint160' },
  ],
  [CommandType.V3_SWAP_EXACT_IN]: [
    { type: 'address' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'bytes' },
    { type: 'bool' },
  ],
  [CommandType.V2_SWAP_EXACT_IN]: [
    { type: 'address' },
    { type: 'uint256' },
    { type: 'uint256' },
    { type: 'address[]' },
    { type: 'bool' },
  ],
  [CommandType.V4_SWAP]: [{ type: 'bytes' }],
  [CommandType.WRAP_ETH]: [{ type: 'address' }, { type: 'uint256' }],
  [CommandType.UNWRAP_WETH]: [{ type: 'address' }, { type: 'uint256' }],
  [CommandType.SWEEP]: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
}

const V4_ACTIONS_ABI_PARAMS: Record<number, readonly AbiParameter[]> = {
  [V4Actions.SWAP_EXACT_IN_SINGLE]: [SWAP_EXACT_IN_SINGLE_STRUCT],
  [V4Actions.SWAP_EXACT_IN]: [SWAP_EXACT_IN_STRUCT],
  [V4Actions.SETTLE]: [{ type: 'address' }, { type: 'uint256' }, { type: 'bool' }],
  [V4Actions.SETTLE_ALL]: [{ type: 'address' }, { type: 'uint256' }],
  [V4Actions.TAKE]: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
}

const V4_ACTION_COMMANDS = new Set([CommandType.V4_SWAP])

function createCommand(
  type: CommandType,
  parameters: unknown[],
): { type: number; encodedInput: Hex } {
  if (V4_ACTION_COMMANDS.has(type)) {
    return { type, encodedInput: parameters[0] as Hex }
  }

  const abiParams = COMMAND_ABI_PARAMS[type]
  if (!abiParams) {
    throw new Error(`No ABI definition for command type ${type}`)
  }

  const encodedInput = encodeAbiParameters(abiParams, parameters as never)
  return { type, encodedInput }
}

export class RoutePlanner {
  commands: Hex
  inputs: Hex[]

  constructor() {
    this.commands = '0x'
    this.inputs = []
  }

  addCommand(type: CommandType, parameters: unknown[], allowRevert = false) {
    const command = createCommand(type, parameters)
    this.inputs.push(command.encodedInput)
    if (allowRevert) {
      command.type = command.type | ALLOW_REVERT_FLAG
    }
    this.commands = this.commands.concat(command.type.toString(16).padStart(2, '0')) as Hex
  }
}

export class V4Planner {
  actions: Hex
  params: Hex[]

  constructor() {
    this.actions = '0x'
    this.params = []
  }

  addAction(action: V4Actions, parameters: unknown[]): V4Planner {
    const abiParams = V4_ACTIONS_ABI_PARAMS[action]
    if (!abiParams) {
      throw new Error(`No ABI definition for V4 action ${action}`)
    }

    const encodedParams = encodeAbiParameters(abiParams, parameters as never)
    this.actions = (this.actions + action.toString(16).padStart(2, '0')) as Hex
    this.params.push(encodedParams)
    return this
  }

  finalize(): Hex {
    return encodeAbiParameters(
      [{ type: 'bytes' }, { type: 'bytes[]' }],
      [this.actions, this.params],
    )
  }
}
