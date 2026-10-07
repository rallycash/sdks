---
"@rallycash/sendor": patch
---

OKX quotes sign with HMAC-SHA256 without `crypto.subtle`, so React Native can quote before the proxy re-signs.
