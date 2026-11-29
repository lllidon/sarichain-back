# MongoDB topology modes

Sarichain supports standalone MongoDB today and can use a replica set later without changing business-service code.

## Environment

```env
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_MODE=auto
```

- `auto` (default): inspect MongoDB's `hello` response. Use sessions and transactions when the server is a replica set or mongos; otherwise execute the workflow sequentially without a session.
- `standalone`: force the sequential standalone path, even if the URI points to a replica set.
- `replica`: require a replica-set or mongos topology. A standalone connection fails clearly when a transaction-backed workflow is called.

For a future replica set, set the URI to the replica-set seed list and include its `replicaSet` query parameter, then use `MONGODB_MODE=auto` or `replica`.

## Important consistency limitation

MongoDB standalone does not support multi-document transactions. In standalone mode, the affected Karsha ledger, inventory workflow, and seller fulfillment operations are executed sequentially. Existing unique keys, conditional updates, state checks, and workflow logs still apply, but sequential writes are **not atomic across collections**. If the Node.js process or server stops between writes, an operation can be partially applied and may require reconciliation from the relevant ledger or order-processing logs.

For workloads that require strict all-or-nothing updates across multiple collections—especially wallet/ledger and inventory/accounting flows—a replica set remains the recommended production topology. The standalone fallback prevents the application from failing solely because transaction support is absent; it does not emulate transaction guarantees.

## Affected workflows

- Karsha credits, debits, monthly decay, and legacy-lot migration.
- Seller inventory staging, reservation release, and accounting posting.
- Seller fulfillment status updates.
