# Business onboarding and tenant registry

## Flow

1. An authenticated marketplace member submits POST /web/business-applications with company details, a preferred three-letter code, province/city codes, and required documents.
2. The application is stored centrally with status submitted. Province and city names are resolved from the Core reference-data collections; client-supplied names are not trusted.
3. A Core administrator reviews it through GET /admin/business-applications and PATCH /admin/business-applications/:id/review.
4. On approval, Core reserves the requested unique three-letter code and creates a BusinessTenant and an owner BusinessMembership. If the requested code is already taken, the administrator should request a different code from the applicant.
5. Core calls POST /api/internal/tenants/provision on the Business API (the Business API applies the global `api` prefix in `src/main.ts`). The route is registered by TenancyModule. The Business API opens the registered cluster/database and runs idempotent tenant bootstrap.
6. Only after provisioning succeeds does the tenant become active. If it fails, the application and tenant remain in provisioning_failed; an administrator can retry with POST /admin/business-applications/:id/provision.

## Central collections

- business_applications: applicant details, preferred code, review state, and provisioning state.
- business_tenants: unique code, dehaat_CODE database name, cluster, owner, and tenant lifecycle.
- business_memberships: many-to-many link between marketplace members and business tenants.
- business_application_documents: encrypted private document bytes and metadata, keyed by applicationId and an opaque storageKey.

The tenant _id is also the stable businessId/tenantId. The three-letter code is a human-friendly login identifier, not a database credential. Database names are resolved only by the trusted Core registry.

## Public member endpoints

- POST /web/business-applications (multipart/form-data)
- GET /web/business-applications
- PATCH /web/business-applications/:id (multipart/form-data, only when the application is needs_information)

Required uploads:
- ownerIdentity: identity card of the business owner or legal representative.
- businessLicense: business license, operating permit, or equivalent proof of activity.
- registrationNotice: incorporation/registration notice for company and cooperative applications.

Optional uploads:
- latestChanges: latest official changes notice.
- taxCertificate: tax registration/economic-code evidence.

Accepted file formats are PDF, JPEG, PNG, and WEBP. Each file is limited to 2 MiB. File signatures are checked server-side; uploaded bytes are encrypted with AES-256-GCM and are never served from a public static directory.

## Administrator endpoints

- GET /admin/business-applications?status=submitted&page=1&limit=25
- PATCH /admin/business-applications/:id/review with decision approved, rejected, or needs_information and optional reviewNote.
- POST /admin/business-applications/:id/provision to retry provisioning.
- GET /admin/business-applications/:id/documents/:storageKey to download one document.

Administrator endpoints require the existing Core access token and AdminGuard. Document downloads are private and non-cacheable.

## Environment

Core API:
- BUSINESS_BACKEND_URL=http://127.0.0.1:3101 (base origin only; the Core service appends `/api/internal/tenants/provision`)
- BUSINESS_PROVISIONING_TOKEN=random secret, at least 32 bytes
- BUSINESS_TENANT_CLUSTER_ID=default
- BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY=64 hexadecimal characters (32 random bytes)

Generate the document key with:
- `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

Business API:
- CORE_PROVISIONING_TOKEN=same random secret
- TENANT_DEFAULT_CLUSTER_ID=default
- TENANT_MONGODB_URI=MongoDB URI

BUSINESS_PROVISIONING_TOKEN and CORE_PROVISIONING_TOKEN must match. Keep them private and never expose them to the browser. The cluster IDs must map to the same MongoDB cluster on the Business API. Back up BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY securely; documents cannot be decrypted without the same key.

## Compatibility

Legacy tenants using business_ObjectId remain resolvable. New tenants use dehaat_CODE. No existing database is renamed automatically. Any legacy-to-code migration must copy and verify data and update the Core registry before retiring the old database.

MongoDB standalone is supported; provisioning uses ordinary database, collection, and index operations and does not require transactions or a replica set.
