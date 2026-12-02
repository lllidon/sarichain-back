# Sarichain Backend — Knowledge Graph

> Snapshot: `main` | Architecture map for future task handoffs. Verify DTOs, guards and service logic before changing contracts.

## Runtime and stack
- NestJS 11 + TypeScript + Mongoose 9 + MongoDB; Swagger at `/docs`.
- Node.js >= 22. Build: `npm run build`; dev: `npm run start:dev`.
- Database: `sarichain`; environment validation is centralized in `src/config/environment.ts`.
- Global validation transforms inputs, whitelists DTO fields and rejects unknown properties.
- Startup performs marketplace migration, admin bootstrap, optional demo seeding and location import.

## Knowledge graph

```mermaid
flowchart TD
  Main["src/main.ts<br/>bootstrap, pipes, Swagger, migrations/seeds"]
  App["src/app.module.ts<br/>Mongo + feature modules"]
  Auth["modules/auth<br/>JWT login, access context, guards"]
  Catalog["modules/catalog<br/>admin catalog API + public web catalog + images"]
  Taxonomy["modules/categories + brands + products<br/>Mongoose models/services"]
  Members["modules/members<br/>members, roles, orders, inventory, workspace"]
  Directory["modules/directory<br/>material suppliers"]
  Locations["modules/locations<br/>province/city reference data"]
  Org["modules/organization<br/>branches, profiles, orders, transport settings"]
  Inspections["modules/inspections<br/>inspector profiles, requests, assignments, reports"]
  DB[("MongoDB: sarichain")]
  Panel["sarichain-panel"]
  Web["sarichain-web"]

  Main --> App
  App --> Auth
  App --> Catalog
  App --> Members
  App --> Directory
  App --> Locations
  App --> Org
  Catalog --> Taxonomy
  Auth --> DB
  Catalog --> DB
  Taxonomy --> DB
  Members --> DB
  Directory --> DB
  Locations --> DB
  Org --> DB
  Inspections --> DB
  Panel -->|"Bearer JWT /admin APIs"| Auth
  Panel --> Catalog
  Panel --> Members
  Panel --> Directory
  Panel --> Org
  Web -->|"/web public + member APIs"| Auth
  Web --> Catalog
  Web --> Members
  Web --> Directory
```

## Domain modules and responsibilities
- **auth**: login by username/phone, JWT, `GET /auth/me`, access-token and admin guards, role/access context.
- **catalog**: authenticated admin catalog CRUD and tags; public `/web/products`, categories, brands; catalog image handling and producer-offer enrichment.
- **categories / brands / products**: Mongoose schemas and base catalog domain models.
- **members**: member records and roles, account upgrades, marketplace profile, web orders/cart/weekly basket/workspace, transport and inventory workflows.
- **directory**: material-supplier directory; published listing for authenticated, approved marketplace producers and management/admin readers, management-only CRUD for administrators. `DirectoryAccessGuard` accepts a marketplace-member token only when the member has a `producerType` and `sellerReview.status === 'approved'` (the same producer capability exposed as `capabilities.sell` by `MarketplaceAccounts`), or a regular management/admin panel token delegated to `AccessTokenGuard`; it sets a client access context for approved producers so `AdminGuard` continues to block their writes.
- **locations**: province/city datasets and query endpoints.
- **organization**: branch/profile configuration, branch-scoped orders, transport orders and tariffs.
- **inspections**: producer inspection requests, approved inspector profiles, distance/specialty matching, inspector opportunity board, assignment decisions, field reports and Karsha rewards.
- **visitor-tracking**: first-party browser-session visitor/session IDs; guest records contain only essential session identity/timestamps (no guest behavioral events, device details, referrer, IP, MAC or fingerprint); authenticated member page/cart/order events; guest/member identities remain separate; 183-day TTL retention; management-only read APIs for visitor/session/activity/audit records. `lastSeenAt` is refreshed for both guest and member visitor/session records when a session start is observed.

## Important data/contract relationships
- Catalog collections: `products`, `categories`, `brands`, shared `tags`. Categories are hierarchical; product variants refer to a master product; offers are producer-owned and are distinct from catalog product records.
- Members: panel users are distinct from marketplace member profiles; customer/producer/service roles may coexist on a shared member account. Phone uniqueness/migration logic is centralized in members services.
- Public catalog prices are derived from current producer offers, not simply the product's base catalog price.
- Web orders are persisted separately from catalog and use current server-side offer/pricing validation.
- Directory material suppliers are not producer offers and do not represent an order/quote workflow.
- Organization access scope is separate from a member's marketplace capabilities.

## Material supplier catalogue (separate from marketplace products and members)

- Supplier province/city values are selected from the shared `locations` module. `provinceCode` and `cityCode` are stored alongside canonical province/city names; `LocationsService.memberPlacement` validates that a selected city belongs to the selected province.
- A supplier may have one official company catalogue attachment in `catalogAsset`, containing its managed asset URL, original display filename and detected MIME type.
- `POST /directory/material-suppliers/assets` is management-only and accepts one PDF, JPEG, PNG or WebP file up to 15 MiB. The server detects the file type from its signature and stores bytes in `supplier_catalog_assets`, addressed by SHA-256.
- `GET /directory/material-suppliers/assets/:id` requires an access token. Member-facing clients must forward the signed-in member token when fetching the PDF/image; do not expose the raw asset collection anonymously.
- `PATCH /directory/material-suppliers/:id/products/:productId` updates the product title/category/subcategory inline. It validates the embedded product belongs to the supplier and that the selected subcategory belongs to the selected category.


- The directory is a distinct domain stored in the `material_suppliers` collection. Supplier organizations are not producer accounts, marketplace sellers, customers, product records or offers.
- Each supplier record owns an embedded `products` catalogue. Entries contain a title, canonical category/subcategory IDs, optional brand, description and image URL, plus publication and display priority. There is intentionally no price, stock, cart, order, quote or checkout field.
- `src/modules/directory/supplier-categories.ts` is the single canonical taxonomy returned by `GET /directory/material-suppliers/categories`. It covers crop protection, fertilizers and plant nutrition, seeds/seedlings/saplings, irrigation and water transfer, machinery/implements, greenhouse equipment, general tools/safety, and livestock/poultry equipment.
- `GET /directory/material-suppliers` and category/asset reads accept a marketplace-member session token only when the account has a producer role (`producerType`) and approved seller review (`sellerReview.status === 'approved'`), or a management/admin panel token. This matches the explicit `capabilities.sell` producer permission. Marketplace tokens are issued by `POST /web/login` and carry `scope: marketplace`; `DirectoryAccessGuard` validates them with `MarketplaceAccounts`. Management/admin tokens continue through `AccessTokenGuard`. Other marketplace members, including customers and pending/unapproved producers, receive 403. Published listing returns active suppliers and products only. Category/subcategory, city, province and text filters are supported. Supplier contact details are therefore visible to approved producers and authorized panel users, not anonymous visitors.
- Management-only `POST /directory/material-suppliers`, `PATCH /directory/material-suppliers/:id`, and `GET /directory/material-suppliers/manage` manage supplier profiles and their embedded catalogue. Product images reuse the managed `/web/catalog-images/:id` image store.
- DTO whitelist/validation deliberately has no price or ordering fields. Product subcategory must belong to its selected canonical category; embedded product IDs must belong to the supplier being edited.
- Consumers: admin management in `sarichain-panel/src/features/directory`; member-facing directory/catalogue in `sarichain-web/src/components/Directory`.
- Existing supplier records remain compatible: missing `products` defaults to an empty list and existing profile/contact/tag fields are retained.

### Supplier official catalogue attachments and canonical locations

## Producer category scope and seller-offer authorization

- Marketplace producer permissions are stored on the member as `allowedProductCategoryIds: string[]` in `src/modules/members/member.schemas.ts`. The member profile exposes this field to the website.
- `POST /web/account-upgrades/producer-categories` in `src/modules/members/account-upgrades.controller.ts` is for an already-approved producer only. It validates the requested category IDs against the `categories` collection, rejects unchanged/empty/oversized selections, snapshots current and requested IDs and labels, and creates a pending `producer_categories` request. A unique partial index prevents more than one pending request of this kind per member.
- The existing management review endpoint `PATCH /members/account-upgrades/:id/review` handles this request kind. On approval it replaces `allowedProductCategoryIds` with the requested set, provided the member is still an approved producer. Category-scope changes do not award the one-time onboarding Karsha credit; rejection leaves the current permissions unchanged.
- Seller offer creation in `src/modules/members/web-workspace.controller.ts` checks that the member is an approved producer and that the selected product's `categoryId` is included in `allowedProductCategoryIds`. The MongoDB product projection must include `categoryId`; omitting it makes the authorization comparison fail even for a correctly authorized producer. This regression was fixed on `main` by adding `categoryId: 1` to the projection (backend PR #7).
- Related website flow: `sarichain-web/docs/KNOWLEDGE_GRAPH.md`. Related review UI: `sarichain-panel/docs/KNOWLEDGE_GRAPH.md`.
- Deployment note: the backend route and authorization fix are source changes on `main`; the running API must be rebuilt/restarted before the fix is effective in production.

## Seller fulfillment build compatibility

- `src/modules/members/seller-fulfillment.service.ts` builds a unique buyer/member ID list from order rows before loading buyer profiles.
- The intermediate collection is a JavaScript `Set<string>`; it must be converted to an array before calling array methods such as `filter` and `map`. Current implementation uses `Array.from(new Set(...))`, then explicitly types the string callback parameters and converts valid values to `Types.ObjectId`.
- This fixes the deployment TypeScript errors TS2339 (`filter` does not exist on `Set<string>`) and TS7006 (implicit `any` for `id`). Merged to `main` in backend PR #8.
- When local builds pass but deployment fails on this line, compare the deployed checkout/commit with `origin/main`; the source being built may differ from the current local tree or may be stale. Confirm the deployed commit contains the `Array.from(new Set(...))` expression.

## Logistics and delivery build compatibility

- `LogisticsEngineService` uses an internal `Point` shape for pickup and destination snapshots. The destination may retain its display text as `label`, `title`, or `address`; keep these optional metadata fields in the type when the cargo mapper reads them. The destination label preference is `label ?? title ?? address`.
- `BasketShippingLine.offerId` is optional. In `web-delivery.ts`, narrow it once with `const offerId = line.offerId?.toLowerCase()` before using it inside a lookup callback; do not call `toLowerCase()` directly on the optional property from inside the callback.
- These changes are TypeScript build-safety fixes only. They preserve the persisted destination text fallback and offer selection behavior; no public endpoint or database contract changes.
- Verification: the two reported TypeScript diagnostics were addressed on `main`. Re-run `npm run build` in the checked-out backend environment to confirm the full project build; this repository currently has no GitHub Actions workflow runs configured for push validation.

## Local catalog image storage

- `src/scripts/download-catalog-images.ts` downloads demo catalog product and category images, converts them to optimized WebP, and writes them under `public/uploads/products/` and `public/uploads/category/`.
- MongoDB image fields must store relative paths only, e.g. `/uploads/products/SC-1001.webp` and `/uploads/category/demo-fresh-produce.webp`; do not persist a host/domain or environment-specific absolute URL.
- `src/main.ts` serves the uploads directory at the `/uploads/` URL prefix. The frontend resolves the relative path against its configured backend base URL (currently `https://admin.dehaat.ir`).
- Run with `npm run catalog:download-images`. The command builds the backend and runs the downloader. Re-running refreshes the local files and demo catalog image paths.

## Inspector opportunity board
- Producer requests are stored in `inspection_requests` with `status: awaiting_inspector`; creating a request does not automatically assign a single inspector.
- `GET /web/inspections` returns `availableRequests` only for approved, active inspectors whose specialties and service radius match each open request. Results are sorted by distance and limited by the management-configured `boardLimit` (1–50, default 10); producer phone, exact coordinates and detailed site notes are withheld until an inspector claims the request.
- On backend startup, legacy unaccepted auto-offers (assignment status `offered` without `volunteeredAt`) are reopened once so existing requests enter the new opportunity board; accepted and completed assignments are not changed.
- `POST /web/inspections/requests/:id/volunteer` atomically claims an open request for the eligible inspector and creates an `offered` assignment. The inspector then selects one of the producer's time slots and confirms it through `PATCH /web/inspections/assignments/:id/decision`.
- Expired or declined claims return the request to the open board and exclude that inspector from the same request. Assignment capacity, eligibility, request state and distance are enforced by the backend.
- The admin panel continues to review inspector applications and submitted reports; the opportunity board itself is in `sarichain-web`.

## Visitor tracking and activity history

- `src/modules/visitor-tracking/visitor-tracking.module.ts` owns the website tracking contract and the management-only read API. The module is registered in `src/app.module.ts` and uses `MarketplaceAccounts` to derive member identity from a valid marketplace bearer token; clients never submit a trusted `memberId`.
- Collections: `visitor_profiles`, `web_sessions`, `activity_events`, and `audit_logs`. TTL indexes retain records for 183 days (approximately six months); indexes support visitor/member/session/event-time lookups and event idempotency.
- Guest policy is essential-only: a browser-session `visitorId` and `sessionId` are recorded with session start timestamps only. Guest page paths, page durations, referrers, user-agent/device details, search terms, cart mutations and product behavior are not collected. No IP or MAC address is stored.
- After successful marketplace login the website rotates/deletes the guest IDs before creating a new member session. Guest profiles are never merged into member profiles. Member sessions are keyed to the authenticated `memberId`; page views, active visible-page duration, product/category/cart/weekly-basket/search and verified order-created events are stored in `activity_events`.
- Member device data is a coarse browser/OS/device summary derived server-side from User-Agent; the raw User-Agent is not stored. Page paths exclude query strings. Authenticated member landing events may retain allowlisted UTM fields and external referrer host; search terms are length-limited and phone/email-like values are discarded.
- Authentication success/failure for marketplace members and panel users, member session start/end, and member/panel-account create/update actions are stored separately in `audit_logs`; CRUD records include target IDs and changed field names only, never field values or password hashes. Passwords, tokens, raw login identifiers, IPs and MAC addresses are never written to these logs.
- Web ingestion endpoints: `POST /web/tracking/session/start`, `POST /web/tracking/events`, and `POST /web/tracking/session/end`. Management-only reads: `GET /tracking/visitors`, `/tracking/sessions`, `/tracking/events`, and `/tracking/audit`; they require `AccessTokenGuard` and `AdminGuard` (management role).
- Event DTOs are allowlisted/versioned and require UUID `eventId`; a unique event index makes retries idempotent. Session IDs are also idempotent. Do not add campaign execution, scoring, offers or messaging to this phase.

## Logistics module boundaries

- `LogisticsEngineService` is the stable facade used by the controller, worker and other backend modules; its public methods delegate to focused services.
- `LogisticsDriverOffersService` owns single-order eligibility, driver offer filtering and the driver's offer list.
- `LogisticsBatchingService` owns worker leasing, stale-acceptance recovery and the periodic batch scan.
- `LogisticsShipmentLifecycleService` owns consolidated shipment acceptance, rollback and completion.
- `LogisticsPolicyService` owns the default policy, policy persistence and policy update rules. Policy DTOs live under `src/modules/logistics/dto/`.
- `LogisticsCargoService` maps persisted orders and order items into the internal cargo model. It reads the existing `orders`, `orderItems` and `products` collections without changing their document contracts.
- `LogisticsVehicleMatcherService` evaluates driver approval, service area, vehicle capabilities and capacity.
- `LogisticsBatchService` creates consolidated shipment documents and records shipment-created events. Driver cost allocation is isolated in `calculations/driver-cost-allocation.ts`.
- Pure logistics calculations (money rounding, coordinate validation, distance and text normalization) belong in `calculations/logistics-calculations.ts`.
- This modularization does not rename collections, change MongoDB schemas, alter logistics policy defaults, or change the existing `/logistics` routes.

## Weekly basket subscription module boundaries

- `WeeklyBasketSubscriptionService` remains the stable facade for existing controllers and workers.
- `WeeklyBasketManagementService` owns subscription creation, updates, pause/resume and cancellation.
- `WeeklyBasketOccurrenceService` owns member occurrence cancellation, worker leases, completion and rescheduling.
- `WeeklyBasketAdminService` owns administrative lists, occurrence summaries and aggregation views.
- `WeeklyBasketBaseService` centralizes existing collections, indexes, member/address eligibility and occurrence generation.
- Tehran timezone conversion and schedule validation are isolated in `weekly-basket-schedule.ts`; input DTOs live under `dto/`.
- Existing weekly subscription/occurrence documents, timing rules, discounts, worker request IDs and routes remain unchanged.

## Visitor tracking module boundaries

- `VisitorTrackingService` remains the stable facade and owns index initialization.
- `VisitorTrackingIngestionService` owns guest/member session creation, event ingestion, idempotency and session ending.
- `VisitorTrackingAdminService` owns visitor, session, event and audit queries.
- `VisitorTrackingBaseService` centralizes the existing tracking collections; allowlisted property sanitization, path handling and user-agent summaries live in `visitor-tracking.utils.ts`.
- Event names and request types live in `visitor-tracking.constants.ts` and `visitor-tracking.types.ts`. Existing retention periods, indexes, guest/member identity rules and tracking contracts remain unchanged.

## Catalog write module boundaries

- `CatalogWriteService` remains the stable facade used by `CatalogController`.
- `CatalogTagWriteService` owns tag creation and normalization.
- `CatalogEntryWriteService` owns brand/category/product create and update rules.
- `CatalogDeleteService` owns relationship-aware deletion checks.
- `CatalogWriteCoordinator` preserves serialized writes and maps existing Mongo validation/duplicate-key outcomes.
- Collection field allowlists and ObjectId conversion live in `catalog-write.constants.ts`; the existing `CatalogWriteDto`, product/category/brand models and public routes remain unchanged.

## Web order module boundaries

- `WebOrderService` remains the stable facade for existing customer order routes.
- `WebOrderQueryService` owns customer order list and detail reads.
- `WebOrderPickupService` owns customer confirmation of farm pickup and the related settlement/workflow events.
- `WebOrderCheckoutService` orchestrates checkout through focused preparation, payment and tracking services.
- `WebOrderCheckoutPreparationService` normalizes the checkout request and validates cart, products, producer offers, quantities, delivery and totals.
- `WebOrderCheckoutPaymentService` owns the Karsha debit, order persistence and automatic refund/repair path.
- `WebOrderCheckoutTrackingService` owns the order-created visitor event and post-checkout cart clearing.
- `WebDeliveryQuoteService` owns delivery options and basket quote requests.
- Checkout request DTOs live under `src/modules/members/dto/`; existing order collections, accounting flow, workflow event names and HTTP routes remain unchanged.

## Inventory workflow module boundaries

- `InventoryWorkflowService` remains the stable facade used by order, seller and accounting workflows.
- `InventoryStockQueryService` owns stock summaries, staging balances, movement history and order processing logs.
- `InventoryReservationService` owns seller-stock reservation, staging warehouse balances and reservation release.
- `InventoryAccountingPostingService` owns accounting confirmation and stock issue posting.
- `InventoryWorkflowBaseService` centralizes existing collections, indexes and workflow log writes. Transaction boundaries, reservation IDs, outbox records and movement types remain unchanged.

## Karsha ledger module boundaries

- `KarshaLedgerService` remains the stable facade for marketplace, settlement, inspection and finance callers; it owns index initialization and the scheduled decay sweep.
- `KarshaLedgerPolicyService` owns the default Karsha policy and conversion rate.
- `KarshaWalletMutationService` owns credit, debit, FIFO lot consumption and escrow-to-account transfers.
- `KarshaWalletDecayService` owns monthly lot decay, legacy balance migration and due-lot sweeps.
- `KarshaLedgerQueryService` owns wallet summaries, member transaction history and administrative ledger queries.
- `KarshaLedgerBaseService` centralizes existing collections, journal synchronization, journal posting and optional transaction handling. Existing ledger IDs, idempotency keys, decay policy and financial journal contracts remain unchanged.

## Store orders module boundaries

- `StoreOrdersController` only handles route binding, authentication context and DTO input.
- `StoreOrdersService` is the stable facade for store-order administration.
- `StoreOrdersQueryService` owns board configuration reads, filtered order lists and order detail projections.
- `StoreOrdersCommandService` owns board configuration updates, status restrictions, financial refunds and order administration mutations.
- Status definitions, board defaults and Karsha minor-unit conversion live in `store-orders.constants.ts`; the existing order collections, status workflow, refund idempotency keys and routes remain unchanged.

## Web workspace module boundaries

- `WebWorkspaceController` keeps the existing routes and authentication binding; all persistence and business rules move to services.
- `WebWorkspaceService` is the stable facade for the member workspace.
- `WorkspaceVehicleService` owns vehicle profile persistence and driver-review reset behavior.
- `WorkspaceEntryService` owns workspace listings, orchard/location records, image access and generic workspace entries.
- `WorkspaceOfferService` owns producer offer creation, price-range validation, bulk offer import and offer-location updates.
- `WebWorkspaceBaseService` centralizes the existing workspace collections. DTOs and section/vehicle/location constants are separated from the controller.
- Existing workspace collections, seller stock movements, category permissions, image storage and routes remain unchanged.

## Order persistence module boundaries

- `OrderPersistenceService` remains the stable facade used by checkout, fulfillment, transport and settlement workflows.
- `OrderPersistenceCreateService` owns idempotent order creation, order-number allocation, line persistence, metadata and initial workflow events.
- `OrderPersistenceQueryService` owns customer order lists, detail projections and timeline assembly.
- `OrderPersistenceBaseService` centralizes existing order collections, indexes, processing logs, idempotency checks and customer-safe summaries.
- Order input types and minor-unit conversion live in `order-persistence.types.ts` and `order-persistence.constants.ts`. Existing order IDs, sequence keys, statuses, money precision and collection contracts remain unchanged.

## Member management module boundaries

- `MembersService` remains the stable facade for existing member controllers and workflows.
- `MemberDirectoryService` owns scoped member lists and initial organization/marketplace seed operations.
- `MemberMutationService` owns member validation, role/review transitions, phone reservation and create/update persistence.
- `MembersBaseService` centralizes member model selection, shared audit writes and existing model/service dependencies.
- Member DTOs, role/group definitions and phone normalization remain the existing contracts; account permissions, branch scoping, review rules and audit behavior are preserved.

## Web delivery module boundaries

- `web-delivery.ts` remains a compatibility barrel for existing checkout and quote callers.
- `web-delivery.constants.ts` owns delivery methods, slots, timing policies and the Tehran date formatter.
- `web-delivery.types.ts` owns basket shipping, delivery point, quote and legacy option contracts.
- `web-delivery-calculations.ts` owns date, stop and money-rounding helpers.
- `web-delivery-quote.ts` owns self-pickup options, basket quote calculation, legacy options and final delivery resolution.
- Existing transport tariffs, route selection, refrigeration/fragile handling, fallback dimensions and quote response fields remain unchanged.

## Marketplace driver order module boundaries

- `MarketplaceDriverOrdersController` keeps the existing driver routes and delegates each action.
- `MarketplaceDriverOrderService` is the stable facade for driver-order operations.
- `DriverOrderQueryService` owns the eligible order board and customer-safe order projections.
- `DriverOrderAcceptanceService` owns eligibility checks, payment hold validation and loading schedule assignment.
- `DriverOrderPickupService` owns pickup state transitions, customer confirmation-code issuance and seller handover events.
- `DriverOrderDeliveryService` owns confirmation-code verification, settlement and delivery completion.
- `DriverOrderBaseService` centralizes driver authorization, Tehran-local date handling and existing order collections. Routes, state transitions and event IDs remain unchanged.

## Account upgrades module boundaries

- `AccountUpgradesController` keeps existing customer and management routes, authentication and multipart upload handling.
- `AccountUpgradesService` is the stable facade.
- `AccountUpgradeSubmissionService` owns document validation/encryption, transport and producer application submission, and producer category-change requests.
- `AccountUpgradeReviewService` owns applicant history, management review, document decryption and approved role/category/vehicle changes.
- `AccountUpgradeBaseService` centralizes existing request/member collections and AES-256-GCM document handling. Existing encryption key configuration, MIME/signature checks, file limits, review rules and one-time Karsha onboarding credit remain unchanged.

## Organization module boundaries

- `OrganizationController` keeps existing organization routes, guards and access context binding.
- `OrganizationService` is the stable facade.
- `OrganizationTransportService` owns transport-order review, eligible-carrier matching, zone tariffs and transport-vehicle administration.
- `OrganizationOrdersService` owns branch-scoped order lists.
- `OrganizationSettingsService` owns branch/profile settings reads and writes.
- DTOs and the settings-list enum are separated from the controller. Existing role scoping, tariff merge defaults, order review transitions and database collections remain unchanged.

## Transport orders module boundaries

- `transport-orders.ts` remains a compatibility barrel for organization administration and delivery services.
- `transport-orders.constants.ts` owns urgency/category/zone options, zone/speed definitions and default tariffs.
- `transport-orders.dto.ts` owns transport order, stop and zone tariff validation contracts.
- `transport-orders.types.ts` owns the persisted zone tariff record contract.
- `transport-orders-calculations.ts` owns route classification, OSRM distance caching, price calculation and eligible-carrier matching.
- Existing tariff defaults, road-distance fallback, route classification, carrier service-area filtering and quote fields remain unchanged.

## API consumers
- `sarichain-panel`: `/auth`, `/catalog`, `/members`, `/directory`, `/locations`, `/organization`, inventory and transport endpoints.
- `sarichain-web`: public `/web/products`, `/web/categories`, `/web/brands`; authenticated `/web/login`, profile, orders, delivery, workspace, transport and location endpoints.

## Producer offer price guardrails

- Product records store an optional price range (min/max) configured by management in the catalog editor. This range is the allowed producer-entered price in Karsha per sale unit, not the customer-facing price.
- The public web catalog preserves the configured value as producerPriceRange while price continues to represent the current seller offer with the existing 15% customer-facing markup.
- The producer offer form displays the range and checks it before submission. The backend is authoritative: POST /web/workspace/products/offers and the Excel offer import both reject missing ranges and prices outside the configured bounds. Variant offers use their own range when configured, otherwise the master product range.
- If a product has no configured range, management must set both minimum and maximum prices before a producer can create or import an offer.

## Location map coordinates

- src/modules/locations/data/cities.json and provinces.json include optional WGS84 latitude/longitude coordinates for city and province centers. Existing MongoDB reference rows are enriched at startup by LocationsService.importMissing; the location endpoints return these coordinates.
- City-center coordinates are enriched from arnpacc/iran-city-coordinates (https://github.com/arnpacc/iran-city-coordinates), MIT licensed (Copyright 2026 arnpacc). Coordinates center the map only; the user must still select the precise farm/warehouse point.
- The website map falls back to the selected province center when a city coordinate is unavailable.

## Change-impact guide
- Cross-cutting startup/config: `src/main.ts`, `src/app.module.ts`, `src/config/`.
- Authentication/authorization: `src/modules/auth/` plus access checks in the target service.
- Request contract: matching `*.dto.ts`; persistence: `*.schema.ts`; business rules: `*.service.ts`; HTTP surface: `*.controller.ts`.
- Public storefront contract changes should be coordinated with `sarichain-web`; admin contract changes with `sarichain-panel`.
- Do not assume a route is writable merely because it is visible in Swagger; inspect guards and service-level access scope.

## Cross-project links
- Admin panel: https://github.com/lllidon/sarichain-panel
- Public website: https://github.com/lllidon/sarichain-web
