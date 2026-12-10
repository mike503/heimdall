FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    age \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App sources only — .dockerignore excludes host node_modules (wrong glibc).
COPY . .
# Belt-and-suspenders if COPY ever brings a prebuilt .node:
RUN npm rebuild better-sqlite3

ENV NODE_ENV=production
ENV HEIMDALL_DB=/data/heimdall.sqlite
ENV HEIMDALL_STORAGE=/data/runs
ENV HEIMDALL_AGE_KEY_PATH=/data/age.key
EXPOSE 8788

CMD ["node", "server.js"]
