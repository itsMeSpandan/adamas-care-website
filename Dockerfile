# Stage 1: Dependencies
FROM node:20-slim AS deps
WORKDIR /app

RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json .npmrc ./
COPY prisma ./prisma/

RUN npm ci

# Stage 2: Builder
FROM node:20-slim AS builder
WORKDIR /app

RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build-time arguments inlined into the client bundle
ARG NEXT_PUBLIC_BASE_URL=http://localhost:3000
ARG NEXT_PUBLIC_SENTRY_DSN=""

ENV NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN

# Build-time fallback values so Next.js static page analysis can import modules safely
ENV DATABASE_URL="mysql://grace:grace@localhost:3306/grace"
ENV SESSION_SECRET="build-secret-placeholder-minimum-32-chars-long"

RUN npx prisma generate && npm run build

# Stage 3: Runner
FROM node:20-slim AS runner
WORKDIR /app

RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=3000

# Copy application files and node_modules with non-root ownership
COPY --chown=node:node --from=builder /app/package.json ./package.json
COPY --chown=node:node --from=builder /app/package-lock.json ./package-lock.json
COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/.next ./.next
COPY --chown=node:node --from=builder /app/public ./public
COPY --chown=node:node --from=builder /app/next.config.mjs ./next.config.mjs
COPY --chown=node:node --from=builder /app/tsconfig.json ./tsconfig.json
COPY --chown=node:node --from=builder /app/lib ./lib
COPY --chown=node:node --from=builder /app/prisma ./prisma

# Ensure .next/cache exists and is explicitly writable by non-root node user
RUN mkdir -p /app/.next/cache && chown -R node:node /app/.next/cache && chmod -R 775 /app/.next/cache

USER node

EXPOSE 3000

CMD ["npm", "run", "start"]
