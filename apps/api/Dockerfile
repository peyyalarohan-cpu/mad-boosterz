FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/sync-engine/package.json packages/sync-engine/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspaces --include-workspace-root
COPY packages ./packages
COPY apps/api ./apps/api
RUN npm run build -w @mad-booster/contracts && npm run build -w @mad-booster/sync-engine && npm run prisma:generate -w @mad-booster/api && npm run build -w @mad-booster/api

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/api ./apps/api
USER node
EXPOSE 4000
CMD ["sh","-c","npm run prisma:migrate -w @mad-booster/api && node apps/api/dist/server.js"]
