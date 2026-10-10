# Backend image for container hosts such as Google Cloud Run.
# Build from the repository root:  docker build -t bhoomojini-lookup-api .
# (Render and Vercel do not use this file.)

FROM node:22-slim AS build
WORKDIR /repo
COPY package.json package-lock.json turbo.json tsconfig.base.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY packages/shared/package.json packages/shared/
RUN npm ci
COPY packages/shared packages/shared
COPY apps/backend apps/backend
RUN npx turbo run build --filter=@bhoomojini/backend

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY packages/shared/package.json packages/shared/
# Runtime dependencies of the backend only; the shared package is already inside the bundle.
RUN npm ci --omit=dev --workspace @bhoomojini/backend && npm cache clean --force
COPY --from=build /repo/apps/backend/dist apps/backend/dist
USER node
WORKDIR /repo/apps/backend
# The host supplies PORT (Cloud Run uses 8080); the server reads it.
CMD ["node", "dist/server.js"]
