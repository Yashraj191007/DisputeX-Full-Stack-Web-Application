# DisputeX Evidence Security Architecture (Task 2)

## 1. Why Cloudinary `secure_url` Is Not Access-Controlled Delivery

A standard Cloudinary `secure_url` (with default delivery `type: 'upload'`) only provides **HTTPS transport encryption** between the client and Cloudinary's CDN. It does **not** enforce authentication, authorization, or expiration:

- Anyone who obtains the URL (from browser history, server/proxy logs, `Referer` headers, or shared links) can download the evidence file indefinitely.
- Deleting or hiding the link in the frontend UI does not revoke access to a public `upload` asset on Cloudinary.

To enforce true access control, DisputeX uploads all new evidence with `deliveryType: 'authenticated'` (`type: 'authenticated'` in Cloudinary, protecting both original assets and derived transformations) and serves files **only** via short-lived, backend-signed URLs (`expires_at` = 300 seconds) generated after verifying dispute-level authorization. Existing `private` assets remain supported via the same signed-URL flow.

---

## 2. Private Delivery & Signed URL Flow

1. **Upload (`POST /api/evidence/:id/upload` and `POST /api/disputes/:id/evidence`):**
   - Validates JWT authentication and dispute ownership (`authorizeDisputeAccess`).
   - Validates file size (`<= 5 MB`), declared MIME type, and actual magic-byte signature (`JPEG`, `PNG`, `WebP`, `PDF`).
   - Scans the in-memory `Buffer` with ClamAV (`malwareScannerService.scan`).
   - Computes SHA-256 from original bytes (`computeSha256`).
   - Uploads to Cloudinary with `type: 'authenticated'` (`resource_type: 'image'` for images, `'raw'` for PDFs) and persists a non-secret `cloudinary://authenticated/<resourceType>/<publicId>` reference rather than a permanent signed `secure_url`.
   - Atomically persists `Evidence` (`publicId`, `resourceType`, `deliveryType`, `format`, `sha256Hash`, `scanStatus`, `scannedAt`) inside `prisma.$transaction`.
   - Upload responses return `{ hasEvidence: true, evidenceId, sha256Hash, deliveryType, scanStatus }` and **never** expose permanent `secure_url` values.

2. **Retrieval (`GET /api/evidence/:id`):**
   - Authenticates caller and verifies dispute authorization (`ADMIN` or owning `MERCHANT`).
   - Generates a short-lived signed download URL (`cloudinary.utils.private_download_url`) with a **300-second** TTL using stored `publicId`, `resourceType`, `deliveryType`, and `format` (without parsing URLs).
   - Dispute list/detail endpoints (`/api/disputes`, `/api/disputes/:id`, `/api/admin/disputes`, `/api/merchants/:id`) strip raw `evidenceUrl` via `sanitizeDisputeForResponse` and expose only `hasEvidence`, `evidenceId`, and `isLegacyEvidence`.

---

## 3. Authorization Rules

`authorizeDisputeAccess` ([auth.middleware.ts](file:///E:/Coding/S116-0726-Brainrot-Full-Stack-with-Nextjs-and-Cloudinary-DisputeX/backend/middleware/auth.middleware.ts)) enforces:
- **`ADMIN`:** Permitted to access any dispute and its evidence.
- **`MERCHANT`:** Permitted **only** when the authenticated user's email (`User.email`) matches `Dispute.merchant.contactEmail`; otherwise rejected with `403 FORBIDDEN`.
- Unauthenticated requests are rejected with `401 Unauthorized`.

---

## 4. File Signature Validation

`detectFileMimeFromBytes` ([evidence.validator.ts](file:///E:/Coding/S116-0726-Brainrot-Full-Stack-with-Nextjs-and-Cloudinary-DisputeX/backend/validators/evidence.validator.ts)) inspects the uploaded `Buffer` header before scanning or uploading:
- **JPEG:** `FF D8 FF`
- **PNG:** `89 50 4E 47 0D 0A 1A 0A`
- **WebP:** `RIFF` (offset `0..3`) + `WEBP` (offset `8..11`)
- **PDF:** `%PDF-` (offset `0..4`)

Files with unsupported signatures or mismatched declared `file.mimetype` are rejected with `400 INVALID_FILE`.

---

## 5. Malware Scanning & Production Configuration

- `malwareScannerService` ([malware-scanner.service.ts](file:///E:/Coding/S116-0726-Brainrot-Full-Stack-with-Nextjs-and-Cloudinary-DisputeX/backend/services/malware-scanner.service.ts)) implements the ClamAV `clamd` TCP **`INSTREAM`** protocol (`CLAMAV_HOST`, `CLAMAV_PORT` defaulting to `3310`).
- **Fail-closed in production:** When `NODE_ENV=production`, if `CLAMAV_HOST` is missing, unreachable, or times out, uploads fail with `503 MALWARE_SCAN_UNAVAILABLE` before any Cloudinary upload or database write occurs.
- **Infected files:** Rejected with `422 MALWARE_DETECTED` before Cloudinary upload or database persistence.
- **Immutability:** `scanStatus` (`CLEAN`) and `scannedAt` are inserted once at `Evidence.create` time and never updated afterward (preserving Task 1's `trg_evidence_immutable` trigger).

---

## 6. Legacy Evidence Limitations

- Pre-Task-2 disputes with `Dispute.evidenceUrl` (or `Evidence.deliveryType` other than `'authenticated'` / `'private'`) were uploaded to Cloudinary with public `upload` delivery.
- Applying Task 2 code does **not** retroactively make old Cloudinary assets private.
- To prevent leaking legacy public URLs, `GET /api/evidence/:id` returns `evidenceUrl: null` with `isLegacy: true` and dispute responses omit `evidenceUrl`, marking those records as requiring secure migration.

---

## 7. Staging Verification Procedure

Before production deployment, verify against a live Cloudinary staging account and ClamAV instance:
1. Upload a PNG/JPEG and a PDF through `POST /api/evidence/:id/upload` and confirm the Cloudinary dashboard shows `type: authenticated`, and that PostgreSQL `Evidence.fileUrl` stores `cloudinary://authenticated/...` with no `/s--` signature.
2. Attempt an unauthenticated `GET` to the asset's unsigned original URL and unsigned transformed image URL, and confirm Cloudinary denies access (`401`/`403`).
3. Call `GET /api/evidence/:id` as:
   - An unauthorized merchant → confirm `403 FORBIDDEN`.
   - The owning merchant / `ADMIN` → confirm `200` with a 300-second signed URL that downloads the file.
4. Wait > 300 seconds (or test a signed URL with `expires_at` in the past) and confirm Cloudinary rejects the expired URL.
5. Call `POST /api/evidence/:id/verify` and confirm `VERIFIED` against the stored SHA-256 hash.
