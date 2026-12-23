# Asset code normalization

`normalizeAssetCode` validates and uppercases Stellar classic asset codes,
returning the branded `AssetCode` type so validated values remain distinguishable
from arbitrary strings in TypeScript:

```ts
import { normalizeAssetCode, type AssetCode } from "@zk-payroll/core";

const code: AssetCode = normalizeAssetCode("usdc"); // "USDC"
```

Codes must contain 1–12 ASCII letters or digits. By default lowercase letters
are accepted and uppercased; pass `{ coerceCodeCase: false }` to reject them.
Invalid inputs throw `AssetIdentityError` with a machine-readable error code.
The normalizer does not include rejected input in its error message or context.
