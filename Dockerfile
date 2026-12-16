FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev
COPY tsconfig.json drizzle.config.ts ./
COPY src src
COPY sim sim
USER node
CMD ["node", "--import", "tsx", "src/main.ts"]
