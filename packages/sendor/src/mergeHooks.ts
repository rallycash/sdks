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

  const onQuote = compose(base?.onQuote, override?.onQuote)
  if (onQuote) {
    hooks.onQuote = onQuote
  }

  const onSubmitted = compose(base?.onSubmitted, override?.onSubmitted)
  if (onSubmitted) {
    hooks.onSubmitted = onSubmitted
  }

  const onOriginConfirmed = compose(
    base?.onOriginConfirmed,
    override?.onOriginConfirmed,
  )
  if (onOriginConfirmed) {
    hooks.onOriginConfirmed = onOriginConfirmed
  }

  const onFilled = compose(base?.onFilled, override?.onFilled)
  if (onFilled) {
    hooks.onFilled = onFilled
  }

  const onFailed = compose(base?.onFailed, override?.onFailed)
  if (onFailed) {
    hooks.onFailed = onFailed
  }

  return hooks
}
