# Hyper Do sync server (docs/2026-12-09-sync-server-design.md): web app + /api/sync on port 8787, data in /data.
#   docker build -t hyperdo-server .
#   docker run -d -p 8787:8787 -v hyperdo-data:/data hyperdo-server
#   docker exec -it <container> node dist-server/hyperdo-server.mjs add-user <name>
FROM node:22-alpine AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:web && npm run build:server

FROM node:22-alpine
WORKDIR /app
ENV HOST=0.0.0.0 PORT=8787 HYPERDO_DATA=/data HYPERDO_TRUST_PROXY=1
COPY --from=build /app/dist-web ./dist-web
COPY --from=build /app/dist-server ./dist-server
VOLUME /data
EXPOSE 8787
USER node
CMD ["node", "dist-server/hyperdo-server.mjs"]
