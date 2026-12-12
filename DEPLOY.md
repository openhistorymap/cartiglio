# Deploying Cartiglio

Cartiglio has two parts:

1. **The editor**: static files (`index.html`, `app/`, `core/`, `vendor/`). No build step. Any static
   host works: GitHub Pages, the OFM static host, or the small nginx service below.
2. **The token proxy** (`proxy/`): a tiny Node service that exchanges the GitHub App's OAuth code
   for a user token (the client secret must stay on a server) and refreshes it. It stores nothing.

Everything else (reading and writing repositories, branches, pull requests) happens in the browser
with the user's own token, directly against `api.github.com`.

Nothing here has been deployed or registered yet. The steps below need the owner's approval
(registering an app, creating repositories and DNS names are public actions).

## 1. Register the GitHub App

On GitHub: **Settings → Developer settings → GitHub Apps → New GitHub App** (for the organisation:
`https://github.com/organizations/openhistorymap/settings/apps/new`).

| Setting | Value |
|---|---|
| GitHub App name | `Cartiglio` (must be unique on GitHub; e.g. `Cartiglio map editor`) |
| Homepage URL | where the editor is served: `https://www.openhistorymap.org/cartiglio/` (GitHub Pages of openhistorymap/cartiglio) |
| Callback URL | the editor's page URL, exactly as served: `https://www.openhistorymap.org/cartiglio/` — add a second one for local work: `http://127.0.0.1:8000/` |
| Expire user authorization tokens | **on** (8-hour tokens with refresh tokens; the proxy refreshes them) |
| Request user authorization (OAuth) during installation | on (install and sign in in one step) |
| Enable Device Flow | off |
| Webhook → Active | **off** (no webhook is used) |
| Repository permissions → **Contents** | **Read and write** (read layers, write commits and branches) |
| Repository permissions → **Pull requests** | **Read and write** (open pull requests) |
| Repository permissions → **Metadata** | Read-only (mandatory) |
| All other permissions | No access |
| Account permissions | none |
| Where can this app be installed | "Any account" so other mappers can use it, or "Only on this account" |

After creating it:

- copy the **Client ID** (`Iv23…`);
- **Generate a new client secret** and keep it for step 2 (it is shown once);
- you do **not** need a private key: Cartiglio uses user-to-server tokens only;
- **Install** the app on the accounts whose repositories it may edit (e.g. the `openfantasymap`
  organisation, selecting the `maps-*` repositories). A user only ever reaches repositories that
  both they and the installation can access.

Cartiglio does not create repositories (that would need the Administration permission). For a new
world, create an empty repository (e.g. `openfantasymap/maps-isola`), install the app on it, and
choose it in the Save dialog.

Sign-in uses the OAuth web flow with PKCE (`code_challenge_method=S256`) and a `state` check; the
proxy forwards the `code_verifier` to GitHub.

## 2. Deploy the token proxy

On the Swarm host with Traefik (the same setup as the other `*.fantasymaps.org` services):

```sh
cd /srv/cartographer                      # or wherever this repository is checked out
printf %s '<client secret>' | docker secret create cartiglio_github_client_secret -
GITHUB_CLIENT_ID=Iv23li... sh tools/deploy-proxy.sh
curl -s https://cartiglio-token.fantasymaps.org/healthz     # → ok
```

`tools/deploy-proxy.sh` builds `cartiglio-proxy:<git sha>` from `proxy/Dockerfile` and deploys the
`cartiglio` stack from `deploy/stack.yml`: one replica (the rate limits are in memory), 96 MB,
behind Traefik on `cartiglio-token.fantasymaps.org` with the `basic` certificate resolver, the
client secret as a Docker secret file. A DNS record for that name must point at the host.

Proxy settings (environment, see `deploy/stack.yml`):

| Variable | Default | Meaning |
|---|---|---|
| `GITHUB_CLIENT_ID` | — | the app's client id (also served at `/config`, so the page needs no build) |
| `GITHUB_CLIENT_SECRET_FILE` / `GITHUB_CLIENT_SECRET` | — | the client secret (file preferred) |
| `ALLOWED_ORIGINS` | — | comma-separated origins allowed to call it; `*` matches one subdomain label |
| `RATE_PER_IP`, `RATE_WINDOW_MS` | 30, 1 h | token exchanges and refreshes per client IP per window |
| `GLOBAL_PER_WINDOW` | 2000 | for everyone, per window |
| `TRUST_PROXY_HOPS` | 1 | take the client IP from the last X-Forwarded-For entry (Traefik's) |
| `PORT` | 8080 | |

It answers `POST /token`, `POST /refresh`, `GET /config`, `GET /healthz`; refuses other origins
(403, no CORS headers), non-JSON bodies, bodies over 4 KB, malformed codes; passes back only the
token fields of GitHub's answer; never logs codes or tokens.

## 3. Serve the editor

Any static host. Two options:

**GitHub Pages** (`openhistorymap/cartiglio`, served at `https://www.openhistorymap.org/cartiglio/` by `.github/workflows/pages.yml`): enable Pages
on the default branch, root folder. The page is then at
`https://openfantasymap.github.io/cartiglio/` — use that exact URL as the app's callback URL, and
keep `https://openfantasymap.github.io` in `ALLOWED_ORIGINS`.

**The OFM host**, as a static nginx service next to the proxy:

```sh
docker build -f deploy/web.Dockerfile -t cartiglio-web:latest .
docker stack deploy -c deploy/stack.yml -c deploy/stack.web.yml cartiglio
```

which serves the editor on `https://cartiglio.fantasymaps.org/`.

If the proxy lives elsewhere, set `proxyUrl` in `app/config.js` (or add `?proxy=https://…` to the
page URL while testing).

## Local development

```sh
python3 -m http.server 8000 --bind 127.0.0.1     # then open http://127.0.0.1:8000/
```

- **Demo GitHub**: open `http://127.0.0.1:8000/?demo=1` — an in-memory GitHub (two empty
  repositories), commits, branches and pull requests work, nothing leaves the page.
- **Personal access token**: Sign in → "Developers: use a personal access token": a fine-grained
  token with Contents and Pull requests read/write on chosen repositories.
- **Proxy locally**: `GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… ALLOWED_ORIGINS=http://127.0.0.1:8000 node proxy/server.js`
  and open `http://127.0.0.1:8000/?proxy=http://127.0.0.1:8080` (the callback URL
  `http://127.0.0.1:8000/` must be registered on the app).

## Third-party services the editor may call (only when the user asks)

| Service | When | Notes |
|---|---|---|
| `api.github.com`, `github.com/login/oauth/authorize` | signing in, opening, saving | the user's own token |
| the token proxy | signing in, refreshing | |
| `tile.openstreetmap.org` | historical work, "modern reference map" switch on | for placing control points only; follow the OSM tile usage policy (light, interactive use); switch it off, or point `referenceTiles` in `app/config.js` at your own tiles |
| `nominatim.openstreetmap.org` | "Find a place" in the Scan panel | one request per search |
| `s3.amazonaws.com/elevation-tiles-prod/terrarium/…` | "Download elevation" | at most 64 tiles per import, cached in the browser (Cache API), credited in `dem.json` |
| IIIF servers | loading a scan | must allow CORS for the scan to be warped |
