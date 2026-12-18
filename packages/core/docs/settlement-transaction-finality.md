# Settlement transaction finality

Use `pollSettlementTransactionFinality(client, txHash, options)` to wait until
the RPC reports a successful settlement transaction and the latest closed
ledger reaches `minConfirmations`. The default threshold is one, meaning the
transaction's inclusion ledger. Higher thresholds add an operational cushion
for RPC/indexer lag; they do not change Stellar consensus finality.

The client must provide `getTransaction(txHash)` and `getLatestLedger()`, with
the latter returning its latest sequence number. Results use safe lifecycle
states (`finalized`, `pending`, `failed`, `not_found`, or `invalid`) and expose
only ledger-depth metadata. Timeout, cancellation, and RPC errors use generic
messages without transaction or payroll payloads. Invalid timeouts, intervals,
or confirmation thresholds are rejected before polling.