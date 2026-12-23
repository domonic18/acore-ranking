# acore-ranking Project Context

## Project Overview

AzerothCore private server ranking service. Replaces legacy PHP `wow_wrapper` with a modern Express + React + TypeScript stack.

## Architecture

- **Monolithic container**: Single Docker image serves both API and static files via Express
- **Backend**: Express + TypeORM (multi-DB: auth/characters/world) + ioredis + pino
- **Frontend**: React 18 + Vite + TanStack Query/Table + Tailwind CSS + shadcn/ui

## Key Design Decisions

1. **Single Docker image**: Frontend build output copied to `backend/dist/public`, served by Express static middleware
2. **API format compatibility**: Response uses `{success, count, data}` to match legacy PHP frontend expectations
3. **Mount spell IDs inlined**: `spell.csv` (48MB) processed at build time to ~3KB TypeScript constant
4. **iframe-first**: All pages designed for embedding, no fixed widths, responsive tables
5. **Height reporting**: When embedded, pages report content height to the parent via `postMessage` so the parent can size the iframe to fit (protocol in `frontend/src/shared/constants/embed.ts`)
6. **Available height**: The parent may push the iframe's usable height down to the child (`height-available`); the child then crops its content to that height with a bottom fade and a "view all" link instead of scrolling inside the iframe (used by the portal homepage's achievement embed, which must stay equal-height with the sidebar)
7. **MCP is read-only and stateless**: `POST /api/mcp` (Streamable HTTP, no sessions) exposes only the Service layer behind a static SHA-256 token hash (`MCP_TOKEN_SHA256`; unset = endpoint 404). Rate limits (per-token QPS + daily quota, per-IP RPM) count in Redis when `REDIS_URL` is configured, else in-process. No database writes anywhere; banlist is deliberately not exposed
8. **Access-traffic export is business-only and Redis-backed**: the SPA beacons every route change to `POST /api/internal/traffic/beacon`; the server normalizes the path (list pages by path, `/character/<lowercase name>` per character, anything unknown → `/other`), aggregates per UTC hour in Redis with a 200 page-key cap (overflow folds into `/other`), counts Beijing-day PV/UV, and serves the service-traffic contract v1 `business` segment at `GET /api/internal/traffic` (Bearer; `TRAFFIC_EXPORT_TOKEN_SHA256`, unset = both endpoints 404). Beacon failures are swallowed; Redis unconfigured → beacons dropped, export 503. No traffic admin page here — acore-portal is the only consumer/viewer
9. **Top-level redirect (low profile)**: `middleware/top-level-redirect.ts` 302-redirects browser address-bar navigations to `TOP_LEVEL_REDIRECT_URL` (default `https://db.lokta.cn/`, empty = off) with `Cache-Control: no-store`. Only GET/HEAD requests outside `/api` whose `Sec-Fetch-Dest` is absent or `document` are redirected; portal iframes (`iframe`), scripts, styles, images, fonts and API calls pass through. It must stay mounted before the static/SPA fallback, otherwise `/` is swallowed by `index.html`

## Directory Structure

- `backend/src/routes/`: Thin HTTP routes only
- `backend/src/services/`: Thick business logic, cache management
- `backend/src/repositories/`: TypeORM query encapsulation
- `backend/src/mcp/`: MCP server (auth gate, rate limiter, tool definitions); tools reuse services, zero new SQL
- `backend/src/services/traffic.service.ts` + `routes/traffic.routes.ts`: access-traffic producer (path normalization, Redis aggregation, contract v1 export)
- `frontend/src/features/`: Feature-based organization (online/ranking/hardcore/...)
- `frontend/src/shared/`: Cross-feature utilities, API client, components

## Environment

- Node.js 20+
- Port: 9000 (Tencent Cloud SCF default)
- MySQL 8+ (read-only connections to AzerothCore databases)
- Redis 7+ (caching with TTL: 60s/300s/1800s)
- `TOP_LEVEL_REDIRECT_URL` (SCF console; default `https://db.lokta.cn/`, empty = site served normally — set it empty in a local `.env` when you need to open the pages directly)

## Development Workflow

- Main branch: `develop`
- CI/CD: GitHub Actions → Docker build → TCR → SCF deploy
- Commit messages: bilingual (English / Chinese)
