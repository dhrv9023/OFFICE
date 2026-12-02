# Project HQ

An interactive virtual office where one person manages a workforce of AI employees.
AI employees run on a real model (Google Gemini) through a local provider service, and every
action they propose goes through the same permission and approval checks as the founder's UI.

**Status:** Phase 2.1 complete (first real AI employee). See [docs/ROADMAP.md](docs/ROADMAP.md).

## Requirements

This is a Node.js / TypeScript project, so there is no `requirements.txt` (that is a Python
convention). Dependencies are declared in [package.json](package.json) and pinned exactly in
[package-lock.json](package-lock.json); `npm ci` installs precisely those versions.

| Requirement | Version                                            | Notes                                       |
| ----------- | -------------------------------------------------- | ------------------------------------------- |
| Node.js     | **20.19+ or 22.12+** (22 LTS or newer recommended) | `.nvmrc` pins 22. Required by Vite 8.       |
| npm         | 10+ (bundled with Node)                            |                                             |
| Git         | any recent version                                 |                                             |
| Browser     | Chrome, Edge, Firefox or Safari (current)          | Uses IndexedDB and WebGL/Canvas for Phaser. |

Data is stored in your browser's IndexedDB. No database or `.env` file is needed. To use AI
employees you also need a Google Gemini API key and **Node 22.18+** (the provider service runs
TypeScript directly); see [AI employees](#ai-employees).

## Setup

### Windows

1. Install Node.js LTS from <https://nodejs.org> (tick "Add to PATH"), and Git from <https://git-scm.com>.
2. Open PowerShell or Git Bash:

   ```powershell
   git clone https://github.com/dhrv9023/OFFICE.git
   cd OFFICE
   npm ci
   npm run dev
   ```

3. Open <http://localhost:5173>.

### Linux / macOS

```bash
git clone https://github.com/dhrv9023/OFFICE.git
cd OFFICE
nvm use          # optional: picks Node 22 from .nvmrc
npm ci
npm run dev      # http://localhost:5173
```

Use `npm install` instead of `npm ci` only if you intend to change dependencies.

## AI employees

The browser never holds the API key. A small local **provider service** keeps it and calls
Gemini; the app reaches it through the dev/preview server's proxy at `/api/provider-service`.

```bash
npm run provider-service   # terminal 1: http://127.0.0.1:8787 (local only)
npm run dev                # terminal 2: http://localhost:5173
```

Then open **Settings → AI provider** and paste your key once (it is written to
`~/.project-hq/credentials.json` with owner-only permissions and never shown again), or start the
service with `GEMINI_API_KEY=…` in its environment so the key never touches the browser at all.
Both `npm run provider-service` and `npm run test:live` also read a git-ignored `.env` file
(`GEMINI_API_KEY=…`, optionally `GEMINI_MODEL=…`); Vite exposes only `VITE_*` variables to the browser,
so nothing in it reaches the app.
Configure an employee (office → employee → **Configure**: provider, model, limits), enable their
**AI access**, and use **Instruct** or **Talk**.

| Variable                      | Default                          | Purpose                                |
| ----------------------------- | -------------------------------- | -------------------------------------- |
| `GEMINI_API_KEY`              | —                                | Key from the environment (preferred)   |
| `PROJECT_HQ_CREDENTIALS_FILE` | `~/.project-hq/credentials.json` | Where a key entered in the app is kept |
| `PROJECT_HQ_PROVIDER_PORT`    | `8787`                           | Service port (127.0.0.1 only)          |
| `PROJECT_HQ_ALLOWED_ORIGINS`  | `http://localhost:5173,…:4173`   | App origins allowed to call it         |
| `PROJECT_HQ_PROVIDER_URL`     | `http://127.0.0.1:8787`          | Where Vite proxies to (dev/preview)    |

This is a **local, single-user** setup: the service accepts only loopback requests from the app's
origin. It is not a hosted multi-user backend. See [docs/PHASE_2_1_REPORT.md](docs/PHASE_2_1_REPORT.md).

## Scripts

| Script                     | What it does                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `npm run dev`              | Vite dev server                                                                     |
| `npm run build`            | Type-check, then production build to `dist/`                                        |
| `npm run preview`          | Serve the production build                                                          |
| `npm run typecheck`        | `tsc -b` (strict)                                                                   |
| `npm run lint`             | ESLint, including layer-boundary rules                                              |
| `npm run format`           | Prettier write (`format:check` to verify)                                           |
| `npm test`                 | Vitest, single run (`test:watch` to watch)                                          |
| `npm run check`            | typecheck + lint + format check + tests                                             |
| `npm run provider-service` | Local provider service holding the model API key                                    |
| `npm run test:live`        | Opt-in real Gemini test (`PROJECT_HQ_LIVE_TESTS=1 GEMINI_API_KEY=… GEMINI_MODEL=…`) |

Run `npm run check` after setup to confirm your environment is healthy.

## Troubleshooting

- **`npm ci` fails or "Unsupported engine"** — your Node is too old. Check `node -v` (need 20.19+ / 22.12+).
- **Vitest fails every file with "failed to find the current suite" on Windows** — start it from a
  path whose drive letter matches its real case (`E:…`, not `e:…`).
- **"The provider service is not running"** — start `npm run provider-service` next to `npm run dev`.
- **Port 5173 already in use** — run `npm run dev -- --port 5180`.
- **`format:check` complains on Windows** — the repo forces LF line endings via
  [.gitattributes](.gitattributes). Re-clone, or run `git add --renormalize .`.
- **Blank page or stale data** — clear the site's IndexedDB in browser DevTools (Application → Storage),
  or use the app's reset option.
- **`scripts/browser/*.mjs`** are optional dev-only verification scripts (need Node 22+ and a local Chrome
  with remote debugging); you do not need them to run the app.

## Stack

React 19 · TypeScript (strict) · Vite · Phaser 3 · Tailwind CSS v4 · Zustand · React Router · Lucide · Vitest.

## Structure

```
src/
  app/         shell, routes, navigation
  components/  reusable UI primitives
  features/    one folder per product area (office, projects, tasks, employees, activity, …)
  domain/      pure TypeScript: types, rules, seed data
  stores/      Zustand state (source of truth)
  commands/    the only write path into stores
  services/    storage, provider-service client
  runtime/     agent runtime: lifecycle, tools, provider interface (capabilities injected)
  providers/   model provider adapters (Gemini), behind the provider interface
  bridge/      typed event bus between Phaser and the app
  game/        Phaser only: isometric maths, scenes, entities, systems, assets
  styles/      Tailwind entry + design tokens
```

Phaser renders; it never owns data. The rules are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and enforced by ESLint.

## Documentation

- [Product spec](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Technical decisions](docs/TECHNICAL_DECISIONS.md)
- [Assets](docs/ASSETS.md)
