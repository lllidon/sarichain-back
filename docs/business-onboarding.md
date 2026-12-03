# Business onboarding and tenant registry

## Flow

1. An authenticated marketplace member submits POST /web/business-applications.
2. The application is stored centrally with status submitted.
3. A Core administrator reviews it through GET /admin/business-applications and PATCH /admin/business-applications/:id/review.
4. On approval, Core allocates a unique, permanent three-letter code, creates a BusinessTenant and an owner BusinessMembership.
5. Core calls POST /internal/tenants/provision on the Business API. The Business API opens the registered cluster/database and runs idempotent tenant bootstrap.
6. Only after provisioning succeeds does the tenant become active. If it fails, the application and tenant remain in provisioning_failed; an administrator can retry with POST /admin/business-applications/:id/provision.

## Central collections

- business_applications: applicant details, review state, and provisioning state.
- business_tenants: unique code, dehaat_CODE database name, cluster, owner, and tenant lifecycle.
- business_memberships: many-to-many link between marketplace members and business tenants.

The tenant _id is also the stable businessId/tenantId. The three-letter code is a human-friendly login identifier, not a database credential. Database names are resolved only by the trusted Core registry.

## Public member endpoints

- POST /web/business-applications
- GET /web/business-applications
- PATCH /web/business-applications/:id (only when the application is needs_information)

## Administrator endpoints

- GET /admin/business-applications?status=submitted&page=1&limit=25
- PATCH /admin/business-applications/:id/review with decision approved, rejected, or needs_information and optional reviewNote.
- POST /admin/business-applications/:id/provision to retry provisioning.

These endpoints require the existing Core access token and AdminGuard.

## Environment

Core API:
- BUSINESS_BACKEND_URL=http://127.0.0.1:3101
- BUSINESS_PROVISIONING_TOKEN=random secret, at least 32 bytes
- BUSINESS_TENANT_CLUSTER_ID=default

Business API:
- CORE_PROVISIONING_TOKEN=same random secret
- TENANT_DEFAULT_CLUSTER_ID=default
- TENANT_MONGODB_URI=MongoDB URI

BUSINESS_PROVISIONING_TOKEN and CORE_PROVISIONING_TOKEN must match. Keep them private and never expose them to the browser. The cluster IDs must map to the same MongoDB cluster on the Business API.

## Compatibility

Legacy tenants using business_ObjectId remain resolvable. New tenants use dehaat_CODE. No existing database is renamed automatically. Any legacy-to-code migration must copy and verify data and update the Core registry before retiring the old database.

MongoDB standalone is supported; provisioning uses ordinary database, collection, and index operations and does not require transactions or a replica set.
