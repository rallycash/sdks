# `@rallycash/sendy`

Inject-on-init swap SDK. The host app passes RPC and chain config. The library never reads `process.env`.

```ts
import { createSendy } from '@rallycash/sendy'

const sendy = createSendy({
  evm: { chainId: 1, rpcUrl: evmRpcUrl },
})
```

`quote` and `send` are not implemented yet.
