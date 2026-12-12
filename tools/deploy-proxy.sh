#!/bin/sh
# Builds the token proxy's image and (re)deploys it as the `cartiglio` Swarm stack, on a single-node
# swarm with Traefik (see deploy/stack.yml). Run from anywhere, after registering the GitHub App
# (DEPLOY.md):
#   printf %s '<client secret>' | docker secret create cartiglio_github_client_secret -
#   GITHUB_CLIENT_ID=Iv23li... sh tools/deploy-proxy.sh
set -e
cd "$(dirname "$0")/.."
[ -n "${GITHUB_CLIENT_ID:-}" ] || { echo "set GITHUB_CLIENT_ID (the GitHub App's client id)" >&2; exit 1; }
docker secret inspect cartiglio_github_client_secret >/dev/null 2>&1 || {
  echo "no Docker secret cartiglio_github_client_secret: printf %s '<client secret>' | docker secret create cartiglio_github_client_secret -" >&2
  exit 1
}
tag="cartiglio-proxy:$(git rev-parse --short HEAD)$(git diff --quiet -- proxy || echo -dirty)"
docker build -t "$tag" -t cartiglio-proxy:latest proxy
PROXY_IMAGE="$tag" GITHUB_CLIENT_ID="$GITHUB_CLIENT_ID" docker stack deploy --resolve-image never -c deploy/stack.yml cartiglio
echo "deployed $tag; check: curl -s https://cartiglio-token.fantasymaps.org/healthz"
