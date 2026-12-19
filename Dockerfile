# syntax=docker/dockerfile:1
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Chromium renders the tailored resume to PDF; Liberation Sans has the same metrics as Arial.
RUN apk add --no-cache tini chromium font-liberation
ENV CHROMIUM_PATH=/usr/bin/chromium-browser
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node data/seed-companies.json ./data/seed-companies.json
COPY --chown=node:node fixtures ./fixtures
COPY --chown=node:node public ./public
COPY --chown=node:node scripts/seed-demo.js scripts/samples.js scripts/rewrite.js scripts/icp.js scripts/fix-emails.js scripts/duplicates.js scripts/replies.js ./scripts/
COPY --chown=node:node data/profile.example.json ./data/profile.example.json
USER node
EXPOSE 8209
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8209/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
