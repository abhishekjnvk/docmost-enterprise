# Docmost Local Enterprise (`ee`) Module

This directory implements self-hosted Enterprise modules inside `apps/server/src/ee/` while keeping upstream core directories (`apps/server/src/core/`, `apps/server/src/integrations/`, `apps/server/src/database/`, and `apps/client/`) unmodified so upstream pulls stay conflict-free.

## How It Works

1. **Module Loading**: `AppModule` loads [EeModule](file:///Users/abhishek/docmost/apps/server/src/ee/ee.module.ts) automatically when `apps/server/src/ee/ee.module.ts` is present. Core controllers/services also resolve optional EE services dynamically via `require('./.../ee/...')` + Nest `ModuleRef`.
2. **Feature Flags**: [LocalBasesEntitlementInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/base/interceptors/local-bases-entitlement.interceptor.ts) appends enabled `Feature.*` keys to `WorkspaceController.getEntitlements` responses based on explicit `LOCAL_*_ENABLED=true` environment variables.
3. **Settings Interception**: [LocalAiSettingsInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/ai/interceptors/local-ai-settings.interceptor.ts), [SecurityGovernanceInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/security/security-governance.interceptor.ts), and [PublicSpaceAppearanceInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/public-space-ee/public-space-appearance.interceptor.ts) persist EE workspace/space settings directly without editing core services.

---

## Included Modules

| Module | Directory | Flag (`=true`) |
| --- | --- | --- |
| Bases & Timeline | `base/` | `LOCAL_BASES_ENABLED`, `LOCAL_BASE_TIMELINE_ENABLED` |
| API Keys | `api-key/` | `LOCAL_API_KEYS_ENABLED` |
| Page Verification | `page-verification/` | `LOCAL_PAGE_VERIFICATION_ENABLED` |
| Page Permissions | `page-permission/` | `LOCAL_PAGE_PERMISSIONS_ENABLED` |
| AI & AI Chat | `ai/`, `ai-chat/` | `LOCAL_AI_ENABLED` |
| MCP Server & Controls | `mcp/` | `LOCAL_MCP_ENABLED` |
| Announcements | `announcement/` | `LOCAL_ANNOUNCEMENTS_ENABLED` |
| Personal Spaces | `personal-space/` | `LOCAL_PERSONAL_SPACES_ENABLED` |
| Templates | `template/` | `LOCAL_TEMPLATES_ENABLED` |
| Sharing Controls | `ai/interceptors/` | `LOCAL_SHARING_CONTROLS_ENABLED` |
| Attachment Full-Text Search | `attachments-ee/` | `LOCAL_ATTACHMENT_INDEXING_ENABLED` |
| PDF & DOCX Import | `document-import/` | `LOCAL_PDF_IMPORT_ENABLED`, `LOCAL_DOCX_IMPORT_ENABLED` |
| Confluence Import | `confluence-import/` | `LOCAL_CONFLUENCE_IMPORT_ENABLED` |
| PDF Export | `pdf-export/` | `LOCAL_PDF_EXPORT_ENABLED` |
| DOCX Export | `docx-export/` | `LOCAL_DOCX_EXPORT_ENABLED` |
| Typesense Search Driver | `typesense/` | `SEARCH_DRIVER=typesense` |
| MFA (TOTP + Backup Codes) | `mfa/` | `LOCAL_MFA_ENABLED` |
| SSO (SAML / OIDC / Google / LDAP) | `sso/` | `LOCAL_SSO_ENABLED` |
| SCIM 2.0 Provisioning | `scim/` | `LOCAL_SCIM_ENABLED` |
| OAuth 2.0 Server & Discovery | `oauth/` | `LOCAL_OAUTH_ENABLED` |
| Access Overview | `access-overview/` | `LOCAL_ACCESS_OVERVIEW_ENABLED` |
| Audit Logs | `audit/` | `LOCAL_AUDIT_LOGS_ENABLED` |
| SIEM Streaming | `siem/` | `LOCAL_SIEM_ENABLED` |
| Security, Retention, Export & Comment Controls | `security/` | `LOCAL_SECURITY_SETTINGS_ENABLED`, `LOCAL_RETENTION_ENABLED`, `LOCAL_EXPORT_CONTROLS_ENABLED`, `LOCAL_VIEWER_COMMENTS_ENABLED` |
| Public Space Appearance | `public-space-ee/` | `LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED` |

---

## Local Setup (From Source)

### 1. Prerequisites
- **Node.js** 22+ (Dockerfiles use `node:26-slim`)
- **pnpm** `12.21.0` (`corepack enable` or `npm i -g pnpm@12.21.0`)
- **Docker** (for local PostgreSQL 18 and Redis 8)

### 2. Start PostgreSQL and Redis

```bash
docker run -d --name docmost-postgres \
  -e POSTGRES_DB=docmost \
  -e POSTGRES_USER=docmost \
  -e POSTGRES_PASSWORD=docmost_local_pass \
  -p 5433:5432 \
  postgres:18

docker run -d --name docmost-redis \
  -p 6380:6379 \
  redis:8 redis-server --appendonly yes --maxmemory-policy noeviction
```

### 3. Configure `.env`

Create `.env` in the repository root based on [.env.example](file:///Users/abhishek/docmost/.env.example):

```env
APP_URL=http://localhost:3001
PORT=3001
APP_SECRET=replace-with-at-least-32-byte-hex-secret
JWT_TOKEN_EXPIRES_IN=30d

DATABASE_URL="postgresql://docmost:docmost_local_pass@127.0.0.1:5433/docmost?schema=public"
REDIS_URL=redis://127.0.0.1:6380

STORAGE_DRIVER=local
FILE_UPLOAD_SIZE_LIMIT=50mb
DISABLE_TELEMETRY=true

# Enable local EE modules
LOCAL_BASES_ENABLED=true
LOCAL_BASE_TIMELINE_ENABLED=true
LOCAL_API_KEYS_ENABLED=true
LOCAL_PAGE_VERIFICATION_ENABLED=true
LOCAL_AI_ENABLED=true
LOCAL_MCP_ENABLED=true
LOCAL_ANNOUNCEMENTS_ENABLED=true
LOCAL_PERSONAL_SPACES_ENABLED=true
LOCAL_TEMPLATES_ENABLED=true
LOCAL_SHARING_CONTROLS_ENABLED=true
LOCAL_PAGE_PERMISSIONS_ENABLED=true
LOCAL_ATTACHMENT_INDEXING_ENABLED=true
LOCAL_PDF_IMPORT_ENABLED=true
LOCAL_DOCX_IMPORT_ENABLED=true
LOCAL_SSO_ENABLED=true
LOCAL_MFA_ENABLED=true
LOCAL_SCIM_ENABLED=true
LOCAL_OAUTH_ENABLED=true
LOCAL_ACCESS_OVERVIEW_ENABLED=true
LOCAL_AUDIT_LOGS_ENABLED=true
LOCAL_SIEM_ENABLED=true
LOCAL_SECURITY_SETTINGS_ENABLED=true
LOCAL_RETENTION_ENABLED=true
LOCAL_EXPORT_CONTROLS_ENABLED=true
LOCAL_VIEWER_COMMENTS_ENABLED=true
LOCAL_CONFLUENCE_IMPORT_ENABLED=true
LOCAL_PDF_EXPORT_ENABLED=true
LOCAL_DOCX_EXPORT_ENABLED=true
LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED=true
```

#### Optional external service variables
- **Typesense**: `SEARCH_DRIVER=typesense`, `TYPESENSE_URL=http://localhost:8108`, `TYPESENSE_API_KEY=...`
- **Server-side PDF Export**: `GOTENBERG_URL=http://localhost:3000`
- **AI Search / Chat**: `AI_DRIVER=openai|gemini|ollama|openai-compatible`, `AI_COMPLETION_MODEL=...`, plus provider API key/URL
- **Google SSO**: `GOOGLE_CLIENT_ID=...`, `GOOGLE_CLIENT_SECRET=...`

### 4. Install, Build & Run

```bash
# Install dependencies
pnpm install --frozen-lockfile

# Build workspace packages, client, and server
pnpm build

# Run in production mode (runs DB migrations automatically on startup)
pnpm start
```

For hot-reload development (frontend + backend):

```bash
pnpm dev
```

Verify the server is healthy:

```bash
curl http://localhost:3001/api/health
```

### 5. Run EE Tests

```bash
pnpm --filter ./apps/server exec jest src/ee
```

---

## Building the Docker Image

The root [Dockerfile](file:///Users/abhishek/docmost/Dockerfile) builds the entire monorepo (`NX_DAEMON=false pnpm build`), which compiles `apps/server/src/ee/` into `/app/apps/server/dist/ee/` automatically.

### Build locally

```bash
# Standard image (from repo root)
docker build -t docmost-ee:local .

# Or using the hardened Dockerfile
docker build -f Dockerfile.hardened -t docmost-ee:local .
```

> **Multi-arch / Linux deployment from macOS**:
> ```bash
> docker buildx build --platform linux/amd64 -t docmost-ee:local --load .
> ```

### Run with Docker Compose

In [docker-compose.yml](file:///Users/abhishek/docmost/docker-compose.yml), replace `image: docmost/docmost:latest` with `image: docmost-ee:local` and pass your `LOCAL_*_ENABLED=true` flags under `environment:` (or via `env_file: .env`):

```yaml
services:
  docmost:
    image: docmost-ee:local
    depends_on:
      - db
      - redis
    env_file:
      - .env
    environment:
      APP_URL: 'http://localhost:3000'
      PORT: '3000'
      DATABASE_URL: 'postgresql://docmost:STRONG_DB_PASSWORD@db:5432/docmost'
      REDIS_URL: 'redis://redis:6379'
    ports:
      - "3000:3000"
    volumes:
      - docmost:/app/data/storage
```

Then start the stack:

```bash
docker compose up -d
```
