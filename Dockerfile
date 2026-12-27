# Raja Emas — server + web dalam satu image.
# Server (Fastify) menyajikan halaman web hasil build, /api, /ws, dan /files di satu port.
# Edge agent dan tablet edge TIDAK masuk image ini: keduanya jalan di cabang.

# ---------- build web + server ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund -w packages/shared -w apps/server -w apps/web
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm -w apps/web run build
# Server TypeScript → JavaScript (apps/server/dist, esbuild): production runs plain JS, no tsx transpiling at startup.
COPY apps/server apps/server
RUN npm -w apps/server run build

# ---------- dependency produksi ----------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
RUN npm ci --omit=dev --no-audit --no-fund -w packages/shared -w apps/server

# ---------- runtime ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8787 \
    TZ=Asia/Jakarta \
    STORAGE_DIR=/data/storage \
    WEB_DIST=/app/apps/web/dist
RUN apt-get update && apt-get install -y --no-install-recommends tzdata ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=build /app/apps/server/dist apps/server/dist
RUN rm -f apps/server/.env && mkdir -p /data/storage apps/server/storage && chown -R node:node /data apps/server/storage
USER node
WORKDIR /app/apps/server
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Hasil build (lihat apps/server/build.mjs). tsx tetap terpasang untuk skrip seed.
CMD ["node", "--enable-source-maps", "dist/index.js"]
