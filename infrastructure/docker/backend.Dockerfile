# One image for api, workers, scheduler and migrations; the command selects the process.
FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/workers ./apps/workers
COPY apps/scheduler ./apps/scheduler
RUN pnpm install --frozen-lockfile --filter "./packages/*" --filter @rci/api --filter @rci/workers --filter @rci/scheduler
ENV NODE_ENV=production
USER node
CMD ["pnpm", "--filter", "@rci/api", "start"]
