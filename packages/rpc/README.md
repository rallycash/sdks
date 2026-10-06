# `@rallycash/rpc`

Injected RPC URL fallback for one-shot calls. `withRpcFallback` takes `rpcUrls` and a `createClient` callback. It does not read `process.env`.

`mode` is `sequential` (default: try URLs in order) or `race` (first success wins).
