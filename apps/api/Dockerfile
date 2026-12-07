# Build from the repository root: docker build -f apps/api/Dockerfile .
# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY packages/contracts/package.json packages/contracts/
COPY packages/shared/package.json packages/shared/
RUN npm ci --workspace @tracemate/api --include-workspace-root
COPY packages packages
COPY apps/api apps/api
RUN npx tsc -b apps/api

FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runtime
ENV NODE_ENV=production
# FFmpeg validates every uploaded FLAC chunk (ADR 018).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY packages/contracts/package.json packages/contracts/
COPY packages/shared/package.json packages/shared/
RUN npm ci --workspace @tracemate/api --omit=dev \
 && npm cache clean --force
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/drizzle apps/api/drizzle
# Private directories owned by the unprivileged user. A new named volume copies this
# ownership and mode, which the API requires for audio storage and the JWT key.
RUN mkdir -p /var/lib/tracemate/audio /var/lib/tracemate/secrets \
 && chown -R node:node /var/lib/tracemate \
 && chmod 700 /var/lib/tracemate/audio /var/lib/tracemate/secrets
USER node
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["node", "dist/index.js"]
