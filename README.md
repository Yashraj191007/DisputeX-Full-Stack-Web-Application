# DisputeX

**A Full-Stack Dispute Management Platform with Secure Evidence Workflows**

DisputeX is a dispute management application for merchants and administrators. It supports dispute creation and tracking, evidence submission, role-based access, activity history, notifications, and automated deadline workflows.

<p align="center">
  <a href="https://s116-0726-brainrot-full-stack-with.vercel.app/"><strong>Live Application</strong></a>
  ·
  <a href="https://github.com/Yashraj191007/DisputeX-Full-Stack-Web-Application"><strong>GitHub Repository</strong></a>
</p>

---

## Overview

DisputeX separates merchant and administrator workflows while providing a TypeScript REST API backed by PostgreSQL. Its evidence workflow is designed around integrity and auditability: uploaded files are validated and scanned, stored using Cloudinary, hashed with SHA-256, and represented by immutable database records.

## Key Features

- **Authentication and Authorization:** JWT authentication, password hashing, and role-based access for merchants and administrators.
- **Dispute Lifecycle Management:** Create, retrieve, and track disputes through defined statuses.
- **Evidence Upload Security:** File type, size, and content validation, with malware scanning before persistence.
- **Evidence Integrity:** SHA-256 hashing at upload and hash recomputation during verification.
- **Database-Enforced Immutability:** PostgreSQL triggers reject UPDATE and DELETE operations on evidence and evidence-verification records.
- **Private Evidence Access:** Evidence is delivered through controlled, short-lived signed access.
- **Audit History:** Evidence verification outcomes and dispute activity are recorded.
- **Admin Dashboard:** Dispute, merchant, and activity statistics with administrative search.
- **Notifications and Scheduled Workflows:** Reminder and escalation jobs for dispute deadlines.
- **Input Validation and Error Handling:** Validated request payloads and centralized API error handling.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | Next.js 16, React 19, TypeScript |
| Styling and UI | Tailwind CSS 4, shadcn/ui, Lucide React |
| Backend | Node.js, Express, TypeScript |
| Database | PostgreSQL |
| ORM | Prisma |
| Authentication | JWT, bcryptjs |
| Validation | Zod |
| Evidence Storage | Cloudinary |
| File Security | File signature validation, malware scanning |
| Integrity | Node.js crypto, SHA-256 |
| Background Jobs | node-cron |
| Testing | Node.js test runner, TypeScript tests, PostgreSQL integration tests |
| Frontend Hosting | Vercel |

## Architecture

The repository separates the Next.js frontend and Express backend. The backend uses a layered structure.

```text
DisputeX/
├── frontend/
│   ├── app/                 # Next.js routes and pages
│   ├── components/          # Reusable UI components
│   ├── features/            # Feature-specific modules
│   ├── hooks/               # Custom React hooks
│   ├── services/            # Frontend API services
│   └── types/               # Frontend TypeScript types
├── backend/
│   ├── controllers/         # HTTP request handlers
│   ├── jobs/                # Scheduled reminder and escalation jobs
│   ├── middleware/          # Authentication, validation, error handling
│   ├── prisma/
│   │   └── migrations/      # Versioned PostgreSQL migrations
│   ├── repositories/        # Database access
│   ├── routes/              # REST API routes
│   ├── services/            # Business logic and evidence verification
│   ├── storage/             # Cloudinary integration
│   ├── tests/               # Unit, API, security and DB integration tests
│   └── validators/          # Request and file validation
├── database/
├── docs/
└── README.md
```

## Evidence Integrity and Security

Evidence is treated as an immutable record after successful submission.

1. The upload is checked for permitted file type, size, and file-signature consistency.
2. Malware scanning runs before the evidence is persisted.
3. The file is uploaded to Cloudinary and a SHA-256 digest is calculated from its bytes.
4. Evidence metadata and the digest are stored in the PostgreSQL `Evidence` table.
5. PostgreSQL triggers reject UPDATE and DELETE operations on `Evidence` and `EvidenceVerification`.
6. The verification endpoint retrieves the stored file, recomputes its digest, compares it with the original digest, and records the verification outcome.

The `EvidenceVerification` table preserves verification attempts and outcomes, including mismatches. Legacy evidence without a stored original digest is treated as unverified rather than assigned an invented hash.

## Dispute Lifecycle

| Status | Meaning |
|---|---|
| `OPEN` | Newly created dispute |
| `UNDER_REVIEW` | Dispute is being reviewed |
| `ESCALATED` | Dispute passed its response deadline |
| `WON` | Resolved in the merchant's favour |
| `LOST` | Resolved against the merchant |

## API Overview

The backend exposes REST endpoints under `/api`.

| Module | Route Prefix | Purpose |
|---|---|---|
| Authentication | `/api/auth` | Registration and login |
| Merchants | `/api/merchants` | Merchant operations |
| Disputes | `/api/disputes` | Dispute management |
| Evidence | `/api/evidence` | Upload, access, and integrity verification |
| Notifications | `/api/notifications` | Notification management |
| Administration | `/api/admin` | Administrative operations and statistics |

The backend health endpoint is `GET /api/health`.

## Testing and Quality

The backend test suite uses Node.js's built-in test runner.

The documented QA run in [backend/TESTING_REPORT.md](backend/TESTING_REPORT.md) reports:

- **49 tests passed, 0 failed, 0 skipped** with a dedicated PostgreSQL test database configured.
- PostgreSQL integration tests for evidence UPDATE/DELETE refusal and tamper detection.
- API authorization tests for unauthenticated and cross-merchant access.
- Upload validation and malware-scanner tests.
- Input validation, sanitization, dispute workflow, and error-handling tests.
- Reported coverage: **77.94% lines, 79.87% branches, and 68.22% functions**.

The PostgreSQL integration tests require a dedicated `TEST_DATABASE_URL`. It must not point to the production database.

## Getting Started

### Prerequisites

- Node.js and npm
- PostgreSQL
- Cloudinary account
- Git

### 1. Clone and Install

```bash
git clone https://github.com/Yashraj191007/DisputeX-Full-Stack-Web-Application.git
cd DisputeX-Full-Stack-Web-Application
npm install
```

### 2. Configure Environment Variables

Create `backend/.env`:

```env
NODE_ENV=development
PORT=8000
DATABASE_URL="your_postgresql_connection_string"
JWT_SECRET="your_long_random_secret"
JWT_EXPIRES_IN=1d
FRONTEND_URL=http://localhost:3000
CLOUDINARY_CLOUD_NAME="your_cloud_name"
CLOUDINARY_API_KEY="your_api_key"
CLOUDINARY_API_SECRET="your_api_secret"
```

Create `frontend/.env.local`:

```env
NEXT_PUBLIC_API_URL=http://localhost:8000/api
```

Use real credentials only in local environment files or your hosting provider's secret manager. Never commit secrets.

### 3. Apply Database Migrations

From the backend directory:

```bash
cd backend
npx prisma generate
npx prisma migrate deploy
```

### 4. Start the Backend

From `backend/`:

```bash
npm run dev
```

The backend listens on the configured `PORT` (8000 in the example).

### 5. Start the Frontend

In another terminal:

```bash
cd frontend
npm run dev
```

Open http://localhost:3000.

### 6. Run Backend Tests

From `backend/`:

```bash
npm test
```

To execute PostgreSQL integration tests, configure a separate `TEST_DATABASE_URL` for a disposable test database.

## Deployment

The frontend is deployed on Vercel:

https://s116-0726-brainrot-full-stack-with.vercel.app/

A complete deployment also requires a separately hosted backend, PostgreSQL database, Cloudinary credentials, and matching frontend/backend origin configuration.

Set `NEXT_PUBLIC_API_URL` to the deployed backend API URL and configure the backend environment variables in the hosting platform.

## Further Documentation

See the `docs/` directory for frontend, backend, API, architecture, database, and development documentation.

---

<p align="center">
<strong>DisputeX</strong><br/>
Reliable dispute workflows with evidence integrity at the core.
</p>
