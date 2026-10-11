# syntax=docker/dockerfile:1.7
#
# STEMotion render service.
#
# The service bundles the Remotion compositions that live in STEMotion_FE, so
# the image carries both projects in the same layout as on disk:
#
#   /workspace/STEMotion_FE       compositions, Tailwind config, their deps
#   /workspace/STEMotion_RENDER   this service
#
# Build it with the front end passed as a second context:
#
#   docker build --build-context fe=../STEMotion_FE -t stemotion-render .
#
# or through STEMotion_BE/docker-compose.yml, which does the same.

FROM node:22-bookworm-slim

# Shared libraries headless Chromium needs, and a font with Vietnamese glyphs
# for any text that is not drawn with a web font.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates fonts-noto-core \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 libdbus-1-3 \
      libdrm2 libgbm1 libnss3 libpango-1.0-0 libxcomposite1 libxdamage1 \
      libxfixes3 libxkbcommon0 libxrandr2 \
 && rm -rf /var/lib/apt/lists/*

# Front end: only what the bundler reads. Dependencies install first so the
# layer is reused while only compositions change.
WORKDIR /workspace/STEMotion_FE
COPY --from=fe package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=fe tsconfig.json tailwind.config.ts postcss.config.mjs remotion.config.ts ./
COPY --from=fe src ./src
COPY --from=fe public ./public

# Render service.
WORKDIR /workspace/STEMotion_RENDER
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src

ENV NODE_ENV=production \
    PORT=4000

# Tailwind looks for its config in the working directory, so the process runs
# from the front end folder; every other path the service uses is absolute.
WORKDIR /workspace/STEMotion_FE
# Browser cache is relative to cwd; install from the same directory as runtime.
RUN node -e "require('/workspace/STEMotion_RENDER/node_modules/@remotion/renderer').ensureBrowser().catch((error) => { console.error(error); process.exit(1); });"
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://localhost:4000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["/workspace/STEMotion_RENDER/node_modules/.bin/tsx", "/workspace/STEMotion_RENDER/src/server.ts"]
