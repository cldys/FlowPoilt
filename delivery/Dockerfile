FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS builder
WORKDIR /srv
ENV TURBO_TELEMETRY_DISABLED=1 CI=true
RUN npm install --global pnpm@11.4.0 --no-audit --no-fund
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build

FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS backend
WORKDIR /srv
COPY --from=builder /srv/ /srv/
USER node
ENTRYPOINT ["node","delivery/boot.cjs"]

FROM nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236 AS web
COPY delivery/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /srv/apps/web/dist/ /usr/share/nginx/html/

FROM pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061 AS datastore
RUN mkdir /var/lib/postgresql/knowledge && chown postgres:postgres /var/lib/postgresql/knowledge
COPY delivery/tablespace.sql /docker-entrypoint-initdb.d/01-tablespace.sql
