FROM node:22-bookworm-slim AS node-build
WORKDIR /app
RUN npm install --global pnpm@10.34.4
ENV PUPPETEER_SKIP_DOWNLOAD=true

FROM node-build AS backend-build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM node-build AS backend-dependencies
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:22-bookworm-slim AS backend
WORKDIR /app
ENV NODE_ENV=production
COPY --from=backend-dependencies /app/node_modules ./node_modules
COPY --from=backend-build /app/dist ./dist
COPY scripts/migrate.cjs ./scripts/migrate.cjs
COPY drizzle ./drizzle
RUN mkdir logs && chown node:node logs
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

FROM backend AS worker-llm

FROM worker-llm AS worker-local
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/ranking
COPY src/models/article-ranking-requirements.txt /tmp/article-ranking-requirements.txt
RUN /opt/ranking/bin/pip install --no-cache-dir -r /tmp/article-ranking-requirements.txt
COPY --chown=node:node --chmod=0644 src/models/article_ranking_runtime.py src/models/article_ranking_features.py src/models/article-ranking-embeddings-model.npz ./src/models/
ENV RSS_ARTICLE_RANKING_PYTHON=/opt/ranking/bin/python
ENV RSS_ARTICLE_RANKING_ENCODER_DIR=/app/src/models/article-ranking-encoder
RUN /opt/ranking/bin/python -B src/models/article_ranking_runtime.py \
    --encoder-dir "$RSS_ARTICLE_RANKING_ENCODER_DIR" --download-encoder
RUN chmod 0755 /app/src /app/src/models
USER node

FROM node-build AS web-build
COPY client/package.json client/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY client/index.html client/tsconfig.json client/vite.config.ts ./
COPY client/public ./public
COPY client/src ./src
ARG VITE_AUTH0_DOMAIN
ARG VITE_AUTH0_CLIENT_ID
ARG VITE_AUTH0_AUDIENCE
ENV VITE_AUTH_MODE=auth0
RUN test -n "$VITE_AUTH0_DOMAIN" && test -n "$VITE_AUTH0_CLIENT_ID" && test -n "$VITE_AUTH0_AUDIENCE" && pnpm build

FROM caddy:2-alpine AS web
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/dist /srv
