# Configuration

Framecast works with no configuration. Everything below is optional and set through environment variables.

## Scripts

| Command | What it runs |
|---|---|
| `npm run dev` | API + MCP server (port 4317, auto-restarts on change) and the Vite dev server (port 5173). Open http://localhost:5173. |
| `npm start` | Builds the web app and serves the app, API and MCP from http://localhost:4317. It sets `NODE_ENV` the POSIX way, so on Windows run it from Git Bash or WSL. |
| `npm run build` | Builds the web app into `dist/`. |
| `npm run typecheck` | Type-checks the whole project. |
| `npm run mcp` | Starts the stdio MCP bridge (for stdio-only clients). |
| `npm run test:mcp` | End-to-end MCP check (HTTP, stdio bridge, host/origin protection). Starts its own server on a spare port with an empty data folder. |
| `npm run mcp:smoke -- <id>` | Runs a set of MCP tools against a project. |
| `npm run mcp:call -- <tool> '<json>'` | Calls a single MCP tool. |

## Environment variables

| Variable | Default | Used by | Description |
|---|---|---|---|
| `API_PORT` | `4317` | server, Vite proxy, stdio bridge | Port for the API and MCP endpoint. |
| `WEB_PORT` | `5173` | Vite, server | Port for the dev web app. |
| `HOST` | `127.0.0.1` | server | Interface the server listens on. Keep the default unless you know you need otherwise: the API can read local image files and drive your editor. |
| `ALLOWED_HOSTS` | *(none)* | server | Comma-separated extra hostnames the server will answer to, besides `localhost`, `127.0.0.1` and `[::1]`. Requests with any other `Host` header, or from a browser page on any other origin, get a 403. This protects against DNS rebinding and cross-site requests from web pages. |
| `DATA_DIR` | `./data/projects` | server | Where recordings, edits and exports are stored. |
| `ASSETS_DIR` | `$DATA_DIR/../uploads` | server | Where uploaded wallpapers are stored. |
| `NODE_ENV` | | server | `production` makes the server also serve the built app from `dist/`. |
| `FRAMECAST_URL` | `http://127.0.0.1:$API_PORT/mcp` | stdio bridge, scripts | MCP endpoint the bridge and the test scripts connect to. |

Relative defaults resolve against the repository folder, not the current working directory, so the server and the stdio bridge always agree on where data lives.

Example: keep recordings on an external drive and run on other ports.

```bash
DATA_DIR=/Volumes/Media/framecast/projects API_PORT=5000 WEB_PORT=5001 npm run dev
```

If you change `API_PORT`, update the MCP URL you gave your client (`http://localhost:5000/mcp` in this example) and set `API_PORT` or `FRAMECAST_URL` in the Claude Desktop config's `env` block.

## Data folder

```
data/
├── projects/
│   └── <project-id>/
│       ├── project.json     # metadata + the full edit state
│       ├── screen.webm      # raw screen recording (with mic audio when recording both)
│       ├── camera.webm      # raw camera recording
│       └── exports/         # finished MP4s
├── uploads/                 # wallpaper images
├── music/                   # cached generated music beds
└── bin/                     # compiled macOS helpers (window crop, teleprompter)
```

`uploads/`, `music/` and `bin/` sit next to the `DATA_DIR` folder (in its parent), so with a custom `DATA_DIR` they move along with it.

Back up or delete `data/` like any other folder. It's ignored by git.
