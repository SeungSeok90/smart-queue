# 개발용 이미지 (frontend, backend 공용). 운영용 이미지는 Phase 9에서 작성합니다.
FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY backend/prisma backend/prisma
COPY backend/prisma.config.ts backend/
COPY frontend/package.json frontend/
RUN npm ci
