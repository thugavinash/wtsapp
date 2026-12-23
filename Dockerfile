# ============================================================================
# PINGBOX — Multi-stage Production Dockerfile (Render Free / Any VPS)
# ============================================================================

FROM node:22-slim AS builder
WORKDIR /app

# Install root & web deps
COPY package*.json ./
COPY web/package*.json ./web/
RUN npm install --no-audit --no-fund && npm --prefix web install --no-audit --no-fund

# Copy source and build backend + animated React frontend
COPY tsconfig.json ./
COPY src ./src
COPY web ./web
RUN npm run build

# Minimal runtime stage
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web/dist ./web/dist

# Non-root user for security
RUN mkdir -p /app/.data && chown -R node:node /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
