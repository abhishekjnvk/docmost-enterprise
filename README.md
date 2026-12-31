# Docmost Local Enterprise (`ee`) Module

This directory implements self-hosted Enterprise modules inside `apps/server/src/ee/` while keeping upstream core directories (`apps/server/src/core/`, `apps/server/src/integrations/`, `apps/server/src/database/`, and `apps/client/`) unmodified so upstream pulls stay conflict-free.

## How It Works

1. **Module Loading**: `AppModule` loads [EeModule](file:///Users/abhishek/docmost/apps/server/src/ee/ee.module.ts) automatically when `apps/server/src/ee/ee.module.ts` is present. Core controllers/services also resolve optional EE services dynamically via `require('./.../ee/...')` + Nest `ModuleRef`.
2. **Always-On Features**: [LocalBasesEntitlementInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/base/interceptors/local-bases-entitlement.interceptor.ts) enables all implemented `Feature.*` keys for non-cloud workspaces out of the box without requiring extra feature-flag environment variables.
3. **Settings Interception**: [LocalAiSettingsInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/ai/interceptors/local-ai-settings.interceptor.ts), [SecurityGovernanceInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/security/security-governance.interceptor.ts), and [PublicSpaceAppearanceInterceptor](file:///Users/abhishek/docmost/apps/server/src/ee/public-space-ee/public-space-appearance.interceptor.ts) persist EE workspace/space settings directly without editing core services.

---

## Included Modules

| Module | Directory | Feature Key(s) |
| --- | --- | --- |
| Bases & Timeline | `base/` | `bases`, `bases:timeline` |
| API Keys | `api-key/` | `api:keys` |
| Page Verification | `page-verification/` | `page:verification` |
| Page Permissions | `page-permission/` | `page:permissions` |
| AI & AI Chat | `ai/`, `ai-chat/` | `ai`, `ai:controls` |
| MCP Server & Controls | `mcp/` | `mcp`, `mcp:controls` |
| Announcements | `announcement/` | `announcements` |
| Personal Spaces | `personal-space/` | `spaces:personal` |
| Templates | `template/` | `templates` |
| Sharing Controls | `ai/interceptors/` | `sharing:controls` |
| Attachment Full-Text Search | `attachments-ee/` | `attachment:indexing` |
| PDF & DOCX Import | `document-import/` | `import:pdf`, `import:docx` |
| Confluence Import | `confluence-import/` | `import:confluence` |
| PDF Export | `pdf-export/` | `export:pdf` |
| DOCX Export | `docx-export/` | `export:docx` |
| Typesense Search Driver | `typesense/` | `SEARCH_DRIVER=typesense` |
| MFA (TOTP + Backup Codes) | `mfa/` | `mfa` |
| SSO (SAML / OIDC / Google / LDAP) | `sso/` | `sso:custom`, `sso:google` |
| SCIM 2.0 Provisioning | `scim/` | `scim` |
| OAuth 2.0 Server & Discovery | `oauth/` | `oauth` |
| Access Overview | `access-overview/` | `access:overview` |
| Audit Logs | `audit/` | `audit:logs` |
| SIEM Streaming | `siem/` | `siem` |
| Security, Retention, Export & Comment Controls | `security/` | `security:settings`, `retention`, `export:controls`, `comment:viewer` |
| Public Space Appearance | `public-space-ee/` | `public-space:appearance` |
| Custom CSS Injection | `custom-css/` | `EE_HIDE_BRANDING`, `EE_HIDE_PUBLIC_COPY_PAGE`, `EE_HIDE_WORKSPACE_ICON`, `EE_FAVICON`, `EE_LIGHT_THEME`, `EE_DARK_PALETTE`, `EE_CUSTOM_CSS` |
| Workspace Favicon | `favicon/` | `EE_FAVICON`, `EE_FAVICON_SPACE` |
| Integrations (Jira, Google Drive, Slack) | `integrations/` | `integrations` |
| Dropbox files & embeds | `integrations/dropbox/` | `integrations:advanced` |

---

## Integrations

`integrations/` registers providers into the core `IntegrationRegistry` from `onModuleInit`, the same way `core/integration/providers/*` does, so no core file changes are needed. Each provider appears in Settings → Integrations as soon as the server boots.

| Provider | `type` | Cards | Extra surface |
| --- | --- | --- | --- |
| Jira | `jira` | issue summary, status, assignee, type icon | binds the workspace to one Atlassian site (`settings.cloudId`) |
| Google Drive | `google_docs` | Doc, Sheet, Slides, Form and Drive file titles + last editor | read-only metadata scope |
| Slack | `slack` | message and channel cards | one shared bot connection + per-member identity link |
| Dropbox | `dropbox` | share-link file cards | `/integrations/dropbox/{resolve,item,children,search,preview,content,thumbnail}` for the client file browser and embeds |

OAuth app credentials are read from the environment, one pair per provider:

```env
INTEGRATION_JIRA_CLIENT_ID= / INTEGRATION_JIRA_CLIENT_SECRET=          # shared with Confluence via credentialsKey "atlassian"
INTEGRATION_GOOGLE_CLIENT_ID= / INTEGRATION_GOOGLE_CLIENT_SECRET=      # separate Google app from GOOGLE_CLIENT_ID (SSO)
INTEGRATION_SLACK_CLIENT_ID= / INTEGRATION_SLACK_CLIENT_SECRET=
INTEGRATION_DROPBOX_CLIENT_ID= / INTEGRATION_DROPBOX_CLIENT_SECRET=
```

The callback URL to register with each provider is `<APP_URL>/api/integrations/oauth/<type>/callback`, e.g. `/api/integrations/oauth/google_docs/callback`. Google needs the `drive.metadata.readonly` restricted scope (app verification applies); Dropbox needs a **Full Dropbox** app with `files.metadata.read`, `files.content.read`, `sharing.read`, `account_info.read`.

Notes:
- Dropbox storage is gated on `integrations:advanced` in the client, so it is listed in `licence/feature-registry.ts` for self-hosted builds.
- All four types are outside core's `CLOUD_INTEGRATION_TYPES`, so `CLOUD=true` hides them; self-hosted shows everything.
- Dropbox storage needs no client work: the file browser and embed UI already ship in the OSS client.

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

## Custom CSS Injection

[custom-css/](file:///Users/abhishek/docmost/apps/server/src/ee/custom-css/custom-css.service.ts) registers a Fastify `onSend` hook that appends a `<style id="ee-custom-css">` to every HTML document the server serves, so branding and surface tweaks land without touching `apps/client/`.

| Variable | Default | Effect |
| --- | --- | --- |
| `EE_HIDE_BRANDING` | `true` | Hides the "Powered by Docmost" footer on public spaces, the space directory and public forms. `false` / `0` / `off` disables it. |
| `EE_HIDE_PUBLIC_COPY_PAGE` | `true` | Removes the "Copy page" button from public space and shared page headers. The code block's copy action is left alone. |
| `EE_HIDE_WORKSPACE_ICON` | `true` | Hides the workspace icon in the app header; the workspace name and its switcher stay usable. |
| `EE_FAVICON` | `workspace` | Swaps the shell's `rel="icon"` links for `/api/ee/favicon`, which redirects to an uploaded icon. `blank` serves an empty `data:,` icon, `off` keeps the shipped Docmost icons. The manifest link is untouched. |
| `EE_FAVICON_SPACE` | — | Space slug to take the tab icon from. Without it the workspace icon wins, then the oldest space that has one. |
| `EE_LIGHT_THEME` | `true` | Restates the light `--dds-*` tokens and the Mantine variables the client pins as literals: a lighter canvas, softer lines and gentler hovers. |
| `EE_DARK_PALETTE` | built-in slate | Ten comma-separated hex shades for `--mantine-color-dark-0` … `dark-9`. Unset uses the built-in palette, `off` / `default` drops the dark rules. |
| `EE_CUSTOM_CSS` | — | Raw CSS appended after the built-in rules. |

Both schemes are restated on `html:root[data-mantine-color-scheme="dark"|"light"]`, one type selector more specific than Mantine's own `:root[...]` blocks, so they win without `!important`. Mantine resolves body, text, dimmed, default and border variables from the dark tuple, so the whole app follows. The built-in dark palette is a dark blue-grey slate (hue 213, ~45% saturation) and measures 13.5:1 for text on the body, 6.4:1 dimmed, 5.0:1 placeholder and 1.9:1 borders; the light tokens sit at 18.1:1, 6.4:1 and 5.0:1 for text, secondary and tertiary on a panel.

Both schemes also set the editor's text hierarchy explicitly: body copy takes the softer step and headings the brighter one, so headings read as headings rather than only larger text. The fixed page header (`[data-page-header="true"]`) gets its own surface in dark and a hairline in light, via an inset shadow so the 45px header height is unchanged.

The hook only reaches HTML that Nest serves itself, i.e. a built client under `apps/client/dist`. When the client is served by the Vite dev server or by an external host, that host's HTML is untouched and the injection has no effect.

---

## Workspace Favicon

[custom-css/](file:///Users/abhishek/Desktop/docmost/apps/server/src/ee/custom-css/custom-css.service.ts) links the shell's icon to `/api/ee/favicon`, and [favicon/](file:///Users/abhishek/Desktop/docmost/apps/server/src/ee/favicon/favicon.controller.ts) answers it: it resolves the workspace from the request host, picks an uploaded icon and redirects to `/api/attachments/img/<type>/<file>`, or answers `204` when nothing is uploaded. The route is unguarded on purpose, since browsers fetch a favicon without a session.

Resolution order: `EE_FAVICON_SPACE`'s space icon, then the workspace icon, then the oldest non-personal space that has an icon. Icons are served as uploaded, so a square image scales best into a tab.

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

In [docker-compose.yml](file:///Users/abhishek/docmost/docker-compose.yml), replace `image: docmost/docmost:latest` with `image: docmost-ee:local`:

```yaml
services:
  docmost:
    image: docmost-ee:local
    depends_on:
      - db
      - redis
    environment:
      APP_URL: 'http://localhost:3000'
      APP_SECRET: 'REPLACE_WITH_LONG_SECRET'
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
