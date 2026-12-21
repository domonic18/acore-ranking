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

## Directory Structure

- `backend/src/routes/`: Thin HTTP routes only
- `backend/src/services/`: Thick business logic, cache management
- `backend/src/repositories/`: TypeORM query encapsulation
- `backend/src/mcp/`: MCP server (auth gate, rate limiter, tool definitions); tools reuse services, zero new SQL
- `frontend/src/features/`: Feature-based organization (online/ranking/hardcore/...)
- `frontend/src/shared/`: Cross-feature utilities, API client, components

## Environment

- Node.js 20+
- Port: 9000 (Tencent Cloud SCF default)
- MySQL 8+ (read-only connections to AzerothCore databases)
- Redis 7+ (caching with TTL: 60s/300s/1800s)

## Development Workflow

- Main branch: `develop`
- CI/CD: GitHub Actions → Docker build → TCR → SCF deploy
- Commit messages: bilingual (English / Chinese)
