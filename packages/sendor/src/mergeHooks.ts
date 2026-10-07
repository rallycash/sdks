import type { SwapHooks } from './types.js'

type Hook<T> = (ctx: T) => void | Promise<void>

function compose<T>(first?: Hook<T>, second?: Hook<T>): Hook<T> | undefined {
  if (!first && !second) {
    return undefined
  }

  return async (ctx: T) => {
    if (first) {
      await first(ctx)
    }
    if (second) {
      await second(ctx)
    }
  }
}

export function mergeHooks(
  base?: SwapHooks,
  override?: SwapHooks,
): SwapHooks {
  const hooks: SwapHooks = {}
  const onSwapEvent = compose(base?.onSwapEvent, override?.onSwapEvent)
  if (onSwapEvent) {
    hooks.onSwapEvent = onSwapEvent
  }
  return hooks
}
