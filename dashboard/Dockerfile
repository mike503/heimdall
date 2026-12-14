# Build stage: native modules need a toolchain the runtime does not.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends age busybox-static ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o node -g node /data
# .dockerignore keeps host node_modules out (wrong glibc).
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NODE_ENV=production
ENV HEIMDALL_DB=/data/heimdall.sqlite
ENV HEIMDALL_STORAGE=/data/runs
ENV HEIMDALL_AGE_KEY_PATH=/data/age.key
USER node
EXPOSE 8788

CMD ["node", "server.js"]
