# Cartiglio token proxy: Node, no dependencies, runs as the unprivileged "node" user.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
USER node
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server.js"]
