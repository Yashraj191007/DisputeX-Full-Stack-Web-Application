# DisputeX

**Enterprise-Style Dispute Management Platform with Immutable Evidence Verification**

DisputeX is a full-stack dispute management platform designed to simplify payment dispute handling for merchants and administrators. It provides a centralized environment for managing disputes, submitting supporting evidence, tracking case activity, monitoring deadlines, and maintaining the integrity of uploaded documents.

The platform combines a Next.js frontend, an Express and TypeScript backend, PostgreSQL persistence, Prisma ORM, and Cloudinary storage. Its evidence management system incorporates SHA-256 hashing, database-enforced immutability, private file delivery, and integrity verification to help protect submitted evidence against unauthorized modification.

---

## 🌟 Key Features

- **Authentication and Role-Based Access Control (RBAC):** JWT-based authentication with separate merchant and administrator experiences. Passwords are hashed using bcryptjs, and protected API routes enforce authentication and authorization.

- **Dispute Management:** Create, retrieve, and track disputes through their lifecycle. Each dispute maintains its associated merchant, amount, currency, reason, status, and relevant timestamps.

- **Immutable Evidence Management:** Evidence is stored as a separate database record rather than relying exclusively on a mutable evidence URL field. PostgreSQL triggers prevent UPDATE and DELETE operations on evidence records.

- **SHA-256 Evidence Integrity:** Generates a SHA-256 digest from uploaded evidence bytes and persists the hash. The verification workflow retrieves the stored file, recomputes its digest, and compares it with the original hash.

- **Evidence Verification History:** Records verification attempts, expected and actual hashes, timestamps, and verification outcomes in an `EvidenceVerification` table.

- **Private Evidence Delivery:** Supports controlled private evidence access using Cloudinary delivery configuration and signed access mechanisms rather than relying on publicly exposed file URLs.

- **Secure File Uploads:** Validates file types, file sizes, and file signatures. Upload processing includes malware-scanning checks before evidence persistence.

- **Database-Level Integrity Protection:** PostgreSQL `BEFORE UPDATE OR DELETE` triggers enforce evidence immutability at the database level, protecting records beyond application-level restrictions.

- **Dispute Activity Tracking:** Maintains records of important dispute events, evidence submissions, and workflow changes.

- **Admin Dashboard:** Provides administrative visibility into dispute statistics, merchant activity, recent disputes, and operational information.

- **Notifications:** Supports notification retrieval and read-status management.

- **Automated Reminder and Escalation Jobs:** Uses `node-cron` for scheduled dispute deadline reminders and escalation workflows.

- **Input Validation and Error Handling:** Uses structured request validation and centralized backend error handling to improve API reliability.

---

## 🛠️ Technology Stack

### Frontend

- Next.js 16
- React 19
- TypeScript
- Tailwind CSS 4
- shadcn/ui
- Lucide React
- Recharts
- Axios

### Backend

- Node.js
- Express.js
- TypeScript
- Prisma ORM
- PostgreSQL
- JWT Authentication
- bcryptjs
- Zod
- node-cron

### Evidence Storage and Security

- Cloudinary
- SHA-256 cryptographic hashing
- Node.js Crypto API
- File signature validation
- Malware-scanning integration
- Signed private evidence delivery

### Testing

- Node.js built-in test runner
- TypeScript test execution
- Supertest/API integration testing
- PostgreSQL integration tests
- Evidence integrity and security tests

### Deployment

- Vercel for frontend hosting
- Separately hosted backend API
- PostgreSQL database
- Cloudinary media storage

---

## 📐 Architecture Overview

DisputeX follows a modular full-stack architecture with a separate frontend and backend.

### Frontend Architecture

The frontend is built using Next.js and React with TypeScript.

Responsibilities include:

- Merchant and administrator interfaces.
- Dispute creation and management.
- Evidence submission and verification views.
- Notification and activity interfaces.
- API communication through reusable service modules.
- Authentication-aware application workflows.
- Reusable UI components and feature-specific modules.

### Backend Architecture

The backend uses Express.js and TypeScript with a layered application structure.

- **Routes:** Define REST API endpoints and attach authentication and validation middleware.
- **Controllers:** Handle HTTP requests and responses.
- **Services:** Implement business logic for disputes, evidence, authentication, and verification.
- **Repositories:** Encapsulate database access.
- **Middleware:** Handle authentication, validation, and centralized error processing.
- **Storage:** Integrates with Cloudinary for evidence storage and retrieval.
- **Jobs:** Execute scheduled reminder and escalation workflows.
- **Validators:** Define request and file validation rules.

### Database Architecture

PostgreSQL stores relational application data using Prisma ORM.

The database includes:

- User and merchant records.
- Dispute records.
- Evidence metadata and integrity hashes.
- Evidence verification history.
- Related dispute workflow and activity records.

The evidence data model separates the dispute record from the evidence record and its verification history.

---

## 🔐 Evidence Integrity and Immutability Architecture

A core engineering feature of DisputeX is its evidence integrity workflow.

The system is designed to preserve submitted evidence and detect changes to stored files.

### 1. Evidence Upload

When a merchant submits supporting evidence:

1. The backend receives the uploaded file.
2. File type, size, and file signature validations are performed.
3. Malware-scanning checks are performed before persistence.
4. The file is uploaded to Cloudinary.
5. A SHA-256 digest is calculated from the original file bytes.
6. Evidence metadata and the hash are persisted in PostgreSQL.

### 2. SHA-256 Hash Generation

The application uses cryptographic hashing to generate a unique digest representing the uploaded file's contents.

The stored digest acts as an integrity reference for future verification.

If the file contents change, the newly calculated SHA-256 digest should differ from the originally stored digest.

### 3. Database-Enforced Immutability

Application-level restrictions alone are insufficient to guarantee immutable records.

DisputeX implements PostgreSQL database triggers through Prisma migrations.

The migration:

`backend/prisma/migrations/20261207000000_immutable_evidence/migration.sql`

Introduces database-level protection using a trigger function named:

`prevent_evidence_mutation()`

The function rejects UPDATE and DELETE operations on:

- `Evidence`
- `EvidenceVerification`

This ensures that evidence records and verification history cannot be modified or deleted through ordinary database operations.

### 4. Evidence Verification

The verification workflow:

1. Retrieves the stored evidence metadata.
2. Retrieves the associated file through the storage integration.
3. Recomputes the SHA-256 hash.
4. Compares the recomputed digest with the originally stored digest.
5. Determines the verification outcome.
6. Records the verification attempt and associated hash information.

The verification outcomes include:

| Outcome | Meaning |
|---|---|
| `VERIFIED` | Recomputed hash matches the stored hash. |
| `MISMATCH` | Recomputed hash differs from the stored hash. |

### 5. Verification History

The `EvidenceVerification` model preserves verification information, including:

- Associated evidence record.
- Expected SHA-256 hash.
- Actual SHA-256 hash.
- Verification outcome.
- Verification timestamp.

This provides an auditable record of integrity verification attempts.

---

## 🗄️ Database Design

DisputeX uses PostgreSQL with Prisma ORM for relational data management.

### Important Data Models

| Model | Responsibility |
|---|---|
| `User` | Stores authenticated user information and roles. |
| `Merchant` | Represents merchant information and associations. |
| `Dispute` | Stores dispute details, status, amount, and merchant association. |
| `Evidence` | Stores evidence metadata, Cloudinary references, and SHA-256 hash. |
| `EvidenceVerification` | Stores evidence integrity verification attempts and outcomes. |
| `Notification` | Stores user notification information. |
| `ActivityLog` | Maintains relevant dispute and application activity records. |

### Evidence Relationships

The evidence data model includes:

- A relationship between a dispute and its evidence.
- A unique dispute association for an evidence record.
- A relationship between evidence and its verification records.
- Database restrictions that prevent evidence and verification records from being deleted or updated.

Prisma schema:

`backend/prisma/schema.prisma`

Database migrations:

`backend/prisma/migrations/`

---

## 📁 Project Structure

```text
DisputeX/
│
├── frontend/
│   ├── app/
│   │   ├── admin/               # Administrator dashboard
│   │   ├── dashboard/           # Merchant dashboard
│   │   ├── disputes/            # Dispute management
│   │   ├── evidence/            # Evidence submission and history
│   │   ├── notifications/       # Notification interfaces
│   │   ├── profile/             # User profile
│   │   └── settings/            # Application settings
│   │
│   ├── components/              # Reusable UI components
│   ├── features/                # Feature-specific modules
│   ├── hooks/                   # Custom React hooks
│   ├── services/                # API service functions
│   ├── lib/                     # Shared utilities
│   └── types/                   # TypeScript definitions
│
├── backend/
│   ├── config/                  # Backend configuration
│   ├── controllers/             # HTTP request handlers
│   ├── jobs/                    # Scheduled background jobs
│   ├── middleware/              # Authentication and validation
│   ├── prisma/
│   │   ├── migrations/          # Database migrations
│   │   └── schema.prisma        # Prisma database schema
│   │
│   ├── repositories/            # Database access layer
│   ├── routes/                  # REST API routes
│   ├── services/                # Business logic
│   ├── storage/                 # Storage integration
│   ├── tests/                   # Backend automated tests
│   ├── validators/              # Request validation
│   └── server.ts                # Backend entry point
│
├── database/                    # Database-related resources
├── docs/                        # Technical documentation
├── package.json
└── README.md
```

---

## 🔑 Authentication and Authorization

DisputeX uses JWT-based authentication and role-based access control.

### Authentication Flow

1. A user registers or logs in.
2. Passwords are hashed using bcryptjs.
3. The backend validates the user's credentials.
4. A JWT is issued after successful authentication.
5. Protected API routes verify the token using authentication middleware.
6. Authorization rules determine whether the authenticated user can access the requested resource.

### Role-Based Access

The platform provides separate merchant and administrator workflows.

- **Merchants:** Manage their disputes, submit evidence, and access relevant notifications.
- **Administrators:** Access administrative dashboards and monitor dispute activity and merchant information.

Protected routes enforce authentication and authorization before processing requests.

---

## 🌐 API Overview

The backend exposes RESTful endpoints under the `/api` prefix.

| Module | Endpoint | Responsibility |
|---|---|---|
| Authentication | `/api/auth` | Registration, login, and user authentication |
| Merchants | `/api/merchants` | Merchant operations |
| Disputes | `/api/disputes` | Dispute creation and management |
| Evidence | `/api/evidence` | Evidence upload, retrieval, and verification |
| Notifications | `/api/notifications` | Notification management |
| Administration | `/api/admin` | Administrative operations and statistics |

### Health Check

```http
GET /api/health
```

Returns the backend health-check response.

---

## ⚙️ Environment Variables and Secrets Management

The application uses environment variables to configure database connections, authentication, frontend communication, and Cloudinary integration.

Create a `.env` file inside the `backend/` directory.

```env
# Application Configuration
NODE_ENV=development
PORT=8000

# PostgreSQL Database
DATABASE_URL="your_postgresql_connection_string"

# Authentication
JWT_SECRET="your_long_random_secret"
JWT_EXPIRES_IN=1d

# Frontend Origin
FRONTEND_URL=http://localhost:3000

# Cloudinary Configuration
CLOUDINARY_CLOUD_NAME="your_cloud_name"
CLOUDINARY_API_KEY="your_api_key"
CLOUDINARY_API_SECRET="your_api_secret"
```

Create a `.env.local` file inside the `frontend/` directory.

```env
NEXT_PUBLIC_API_URL=http://localhost:8000/api
```

### Security Considerations

- Never commit `.env` or `.env.local` files.
- Use strong, randomly generated JWT secrets.
- Keep Cloudinary credentials private.
- Use environment-specific database credentials.
- Use separate credentials and databases for development, testing, and production.
- Never expose backend secrets through frontend environment variables.

---

## 🚀 Local Installation

### Prerequisites

- Node.js (LTS recommended)
- npm
- PostgreSQL
- Cloudinary account
- Git

### 1. Clone the Repository

```bash
git clone https://github.com/Yashraj191007/DisputeX-Full-Stack-Web-Application.git

cd DisputeX-Full-Stack-Web-Application
```

### 2. Install Dependencies

From the project root:

```bash
npm install
```

### 3. Configure Environment Variables

Create the following files:

- `backend/.env`
- `frontend/.env.local`

Populate them using the environment variable templates provided above.

### 4. Generate Prisma Client

Navigate to the backend:

```bash
cd backend
```

Generate the Prisma client:

```bash
npx prisma generate
```

### 5. Apply Database Migrations

Apply the committed migrations to your PostgreSQL database:

```bash
npx prisma migrate deploy
```

### 6. Start the Backend

From the backend directory:

```bash
npm run dev
```

The backend uses the configured port. The example configuration uses port `8000`.

### 7. Start the Frontend

Open another terminal:

```bash
cd frontend
npm run dev
```

Open the application at:

http://localhost:3000

---

## 🧪 Testing and Quality Assurance

DisputeX includes automated tests covering backend business logic, API behavior, database operations, and security-sensitive workflows.

The test suite uses Node.js's built-in test runner with TypeScript support.

### Test Coverage Areas

- Authentication and authorization.
- Evidence upload and validation.
- Evidence immutability.
- SHA-256 integrity verification.
- PostgreSQL trigger enforcement.
- Evidence verification history.
- Upload security and malware-scanning behavior.
- Dispute workflow and status transitions.
- Input validation and sanitization.
- API error handling.
- Access-control enforcement.

### Documented Test Results

The backend testing report at `backend/TESTING_REPORT.md` documents the following QA results:

| Metric | Result |
|---|---:|
| Total tests | 49 |
| Passed | 49 |
| Failed | 0 |
| Skipped | 0 |
| Line coverage | 77.94% |
| Branch coverage | 79.87% |
| Function coverage | 68.22% |

The report includes PostgreSQL integration testing for:

- Evidence UPDATE refusal.
- Evidence DELETE refusal.
- Evidence modification detection.
- Verification record immutability.

### Running Tests

From the backend directory:

```bash
npm test
```

PostgreSQL integration tests require a dedicated `TEST_DATABASE_URL` configured for a disposable test database.

**Important:** Never run destructive integration tests against a production database.

---

## 🚀 Deployment

The frontend is deployed using Vercel.

**Live Application:**

https://s116-0726-brainrot-full-stack-with.vercel.app/

The application also requires a separately hosted backend API, PostgreSQL database, and Cloudinary configuration.

### Frontend Deployment

Configure the frontend environment variable:

```env
NEXT_PUBLIC_API_URL=your_deployed_backend_api_url
```

### Backend Deployment

Configure the following environment variables in the backend hosting provider:

- `DATABASE_URL`
- `JWT_SECRET`
- `JWT_EXPIRES_IN`
- `FRONTEND_URL`
- Cloudinary credentials
- Application port and environment configuration

Database migrations should be applied during the deployment process.

---

## ⚠️ Known Limitations and Future Improvements

The following areas can be considered for future development:

- Expanded automated testing and broader coverage.
- More granular administrator permissions.
- Advanced dispute analytics and reporting.
- Improved audit and compliance reporting.
- Enhanced notification delivery mechanisms.
- Additional monitoring and operational observability.
- Expanded dispute workflow automation.
- Further improvements to evidence lifecycle and storage monitoring.

---

## 🌿 Git Workflow

The project uses Git and GitHub for version control and collaborative development.

A typical development workflow includes:

1. Create a feature or fix branch.
2. Implement changes within the relevant application module.
3. Run relevant backend tests.
4. Review changes and check for regressions.
5. Commit changes with descriptive messages.
6. Push changes to GitHub.
7. Merge reviewed changes into the main development branch.

Recommended commit prefixes:

| Prefix | Purpose |
|---|---|
| `feat:` | New functionality |
| `fix:` | Bug fixes |
| `test:` | Test additions or modifications |
| `docs:` | Documentation updates |
| `refactor:` | Internal code improvements |

---

## 📚 Documentation

Additional technical documentation is available in the `docs/` directory.

- [Frontend Documentation](docs/frontend.md)
- [Backend Documentation](docs/backend.md)
- [API Documentation](docs/api.md)
- [Architecture Documentation](docs/architecture.md)
- [Database Documentation](docs/database.md)
- [Development Guide](docs/development-guide.md)

---

<p align="center">
  <strong>DisputeX</strong><br/>
  Building reliable dispute workflows with evidence integrity at the core.
</p>

**Author:** Yashraj Jagtap
