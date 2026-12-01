# The dashboard (frontend/, Next.js) for a Coolify (or any Docker) deployment. Build context: the repo root.
#
# Laid out like the repo: the app runs from /app/frontend and finds schema.sql and tools/apply-schema.js one
# level up (/app), as on a team computer (lib/schema.js). Like the Vercel copy it has no scraper.js and no
# puppeteer, so it never runs PhilGEPS fetches itself (lib/fetchJobs.js CAN_RUN_FETCHES): the office PC and
# the Supabase schedules (tools/setup-schedules.js -> /api/...) keep doing that, nothing fetches twice.
#
# NEXT_PUBLIC_* values are baked into the browser code at build time: in Coolify tick "Build Variable" for
# NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY. See docs/COOLIFY.md.

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- Dashboard packages (incl. build tools) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- Build ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app/frontend
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
# All three on (data, documents and sign-in on this server): the pages don't use Supabase, so its address isn't needed
ARG NEXT_PUBLIC_DATA_VIA_SERVER
ARG NEXT_PUBLIC_DOCUMENTS_ON_SERVER
ARG NEXT_PUBLIC_AUTH_MODE
ENV NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL} \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=${NEXT_PUBLIC_SUPABASE_ANON_KEY} \
    NEXT_PUBLIC_DATA_VIA_SERVER=${NEXT_PUBLIC_DATA_VIA_SERVER} \
    NEXT_PUBLIC_DOCUMENTS_ON_SERVER=${NEXT_PUBLIC_DOCUMENTS_ON_SERVER} \
    NEXT_PUBLIC_AUTH_MODE=${NEXT_PUBLIC_AUTH_MODE} \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/frontend/node_modules ./node_modules
COPY frontend/ ./
RUN test -n "$NEXT_PUBLIC_SUPABASE_URL" \
 || { test "$NEXT_PUBLIC_DATA_VIA_SERVER" = 1 && test "$NEXT_PUBLIC_DOCUMENTS_ON_SERVER" = 1 && test "$NEXT_PUBLIC_AUTH_MODE" = own; } \
 || (echo "NEXT_PUBLIC_SUPABASE_URL is not set (Coolify: mark it as a Build Variable), and the pages still use Supabase" && exit 1)
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && rm -rf .next/cache

# ---- Run ----
FROM ${NODE_IMAGE} AS run
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app

# Root packages for the tools below (pg, dotenv, supabase-js), not the scraper's puppeteer/Chrome; @napi-rs/canvas lets
# OCR draw pages without a scanned picture (lib/ocr.mjs, as the GitHub OCR job does), found from /app/frontend too
RUN echo '{"private":true}' > package.json \
 && npm install --omit=dev --no-audit --no-fund --no-package-lock pg@^8.23.1 dotenv@^18.0.8 @supabase/supabase-js@^2.118.0 @napi-rs/canvas@0.1.80 \
 && npm cache clean --force
COPY schema.sql ./
# apply-schema.js: run on start (lib/schema.js). add-user.js: create a dashboard account or reset its password
# from Coolify's terminal: node ../tools/add-user.js <username or email> [password] (uses SUPABASE_URL/SUPABASE_KEY)
# copy-to-private-db.mjs: copies the tables from Supabase into the private database (docs/COOLIFY.md)
# check-own-login.mjs: tests an account with our own sign-in before it is switched on (docs/COOLIFY.md)
# checkup.mjs + audit-readings.mjs: the regular system check-up, from /app/frontend: node ../tools/checkup.mjs
COPY tools/apply-schema.js tools/add-user.js tools/import-auth-users.js tools/copy-to-private-db.mjs tools/check-own-login.mjs tools/checkup.mjs tools/audit-readings.mjs ./tools/
COPY --from=build /app/frontend ./frontend

# Next writes its runtime cache under .next; apply-schema writes /app/.schema-applied.
# /data/documents: the bid documents with STORAGE_BACKEND=disk (Coolify Persistent Storage mounted there). Made here,
# owned by the app's user, so a new volume mounted on it starts out writable by the app.
RUN mkdir -p /data/documents && chown -R node:node /app /data
USER node
WORKDIR /app/frontend

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/robots.txt').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# next start, listening on all interfaces (package.json's start script binds 127.0.0.1 for team computers)
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0"]
