# Logistics Subsystem — v1

## Boundary and extraction strategy

The logistics domain is implemented as a standalone Nest module at src/modules/logistics and exposes its own /logistics/* route namespace. It currently runs inside the Sarichain API process and shares the existing MongoDB connection, marketplace authentication, order documents, and Karsha ledger.

The module is intentionally isolated so it can later move to a separate service. Keep logistics policy, matching, batching, offer, shipment, and cost-allocation rules inside this module. Other domains should communicate through the documented routes or narrow service interfaces rather than importing its internal helpers.

## Current integration points

- LogisticsModule is imported by AppModule.
- LogisticsEngineService is globally exported so the existing marketplace driver-order controller can apply the same single-order eligibility rules.
- The existing driver order list and acceptance flow remain available for single orders, but their ready-for-pickup rows are filtered and validated by the logistics engine.
- OrderSettlementService reads the per-order driver cost share for consolidated shipments and transfers the logistics margin to marketplace_logistics_revenue.
- WebOrdersController and web-delivery.ts support pickup_at_farm, including customer confirmation and settlement without a driver.
- The logistics worker runs in-process and uses a MongoDB lease so multiple API instances do not intentionally process the same batching tick.

## API

### Driver

- GET /logistics/driver/offers
  - Returns singleOrders, consolidatedShipments, and activeConsolidatedShipments.
  - Requires an approved marketplace driver token.
- POST /logistics/driver/shipments/:id/accept
  - Body: { "loadingDate": "YYYY-MM-DD", "loadingSlot": "morning|afternoon|evening" }.
  - Claims the shipment, reserves each order with a unique lock document, assigns the orders to the driver, and records the per-order allocation.
  - Acceptance is idempotency-safe at the shipment claim boundary; interrupted partial assignments are recovered by the worker.

### Management

- GET /logistics/admin/policy
- PATCH /logistics/admin/policy
- POST /logistics/admin/batching/run
- GET /logistics/admin/shipments?status=offered|assigned|expired|cancelled

Management routes require a panel JWT whose user has the management role.

## MongoDB collections

- logistics_policies: versioned, editable matching and batching policy.
- logistics_shipments: candidate batches, accepted missions, snapshots, and financial allocation.
- logistics_order_locks: unique _id per order while an accepted shipment is being assigned or executed.
- logistics_worker_leases: single-worker lease for batching.
- logistics_events: append-only shipment lifecycle events.

The module creates its own indexes during initialization. No mandatory Replica Set or multi-document transaction is required.

## Initial matching policy

Vehicle rules are stored in logistics_policies and can be changed through the management API. The initial defaults distinguish motorcycles, cars, pickups, vans, truckettes, and trucks. Rules include single/consolidated eligibility, minimum billable weight, minimum capacity fill, maximum stops, default volume capacity, fallback delay, refrigeration support, and fragile-cargo support.

The default minimum single-order weights for truckette and truck prevent small parcels from appearing in heavy-vehicle feeds. The values are initial operational defaults, not legal payload certifications; each vehicle's approved capacityKg remains the hard upper bound. Cold-chain cargo requires both the vehicle-type policy capability and a driver vehicle profile whose bodyType is explicitly refrigerated.

Cargo is derived from the order item and product physical data. If product dimensions or weight are absent, the current catalog delivery defaults are used for estimation. New product/order snapshots should be added before changing physical product metadata semantics.

## Batching and financial model

The worker scans paid, escrow-held, ready-for-pickup orders. It groups orders by pickup proximity, destination proximity, province pair, and compatible cold-chain temperature band. A candidate is created only when the configured minimum order count, stop limits, and savings threshold are met.

The first version uses straight-line geographic distance for candidate clustering. It does not claim road-route optimization or final ETA. Route optimization can be introduced behind the same shipment contract later.

Customer freight is locked at checkout. Consolidation savings belong to the platform; they are not refunded to customers.

For a batch:

- customerFreightTotalKar: sum of the freight already collected from the orders.
- driverPayoutTotalKar: configured fraction of the combined freight; initial default is 80%.
- platformLogisticsMarginKar: difference between collected freight and driver payout.
- orderAllocations: driver cost share and platform logistics margin attributed to each order by chargeable weight, capped so no order funds more than its own prepaid freight.

Example: ten orders each paid 1 KAR; combined freight collected is 10 KAR. With the initial 0.8 driver-cost ratio, driver payout is 8 KAR and logistics margin is 2 KAR. The existing product marketplace margin remains a separate settlement allocation.

The settlement service pays the driver only the order's allocated share and transfers the remaining freight margin to marketplace_logistics_revenue. No customer refund is created for consolidation savings.

## Farm pickup

pickup_at_farm is a zero-fee delivery method. It requires each selected offer to have a pickup location, does not require a customer destination address, is excluded from driver matching and batching, and is completed by an authenticated customer confirmation once the order is ready for pickup. Settlement pays producers and the product marketplace margin, with no driver payout.

## Interprovincial policy

Interprovincial candidates use a separate policy: minimum order count, minimum weight, minimum volume, and maximum wait hours. The worker only groups orders with the same known origin/destination province pair. After the configured wait, the normal single-order fallback rules can expose sufficiently large freight to eligible heavy vehicles.

Province metadata must be present on every producer pickup location and the customer destination to classify a route as interprovincial. Orders with missing province metadata are not consolidated until the route can be classified safely.

## Operational safeguards

- Order locks use a unique order key; a shipment cannot successfully claim the same order twice.
- Shipment acceptance uses conditional updates, not read-then-write assumptions.
- Partial acceptance is rolled back; stale accepting shipments are recovered by the worker.
- Settlement uses per-order idempotency keys and keeps product marketplace margin separate from logistics margin.
- Worker leases and order locks work on MongoDB standalone.
- The batching worker rotates its scan marker across ready orders so a large set of old or ineligible orders does not permanently starve newer candidates.
- Driver eligibility is checked both when listing and when accepting single orders.

## Known v1 limits / next upgrades

- Clustering uses straight-line distance rather than a road routing matrix.
- Candidate groups are greedy and anchor-based, not a global vehicle-routing optimizer.
- Driver offers are returned dynamically by the driver feed; durable per-driver offer history and push notifications are future work.
- The first version does not yet support hub cross-docking or multi-leg transfer handoffs.
- Interprovincial classification depends on province fields being present in location snapshots.
- Shipment cancellation, driver rejection reasons, and automated fallback escalation need a dedicated follow-up iteration.
- The driver UI presents shipment summary and accepts a mission; per-order pickup and delivery actions continue through the existing order workflow.

## Extraction contract

When extracting this module into a separate service:

1. Move the logistics_* collections and this module's policy/worker code.
2. Keep the /logistics/* API contract stable.
3. Replace direct order and settlement collection access with authenticated internal APIs or an outbox/event contract.
4. Preserve order-level logistics snapshots and the marketplace_logistics_revenue ledger account.
5. Keep idempotency keys stable across the migration.
