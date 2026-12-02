FROM node:22-alpine AS base
WORKDIR /app

# Copy workspace manifests
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

# Install dependencies (skip postinstall until Prisma schema is copied)
RUN npm ci --ignore-scripts

# Copy API source and Prisma schema
COPY apps/api ./apps/api

# Generate Prisma client (dummy URL only needed at build time for prisma generate)
ENV DATABASE_URL="postgresql://postgres:pass@localhost:5432/postgres"
RUN npm --workspace=apps/api run generate

WORKDIR /app/apps/api
EXPOSE 8000

CMD ["sh", "-c", "npx prisma migrate deploy && npm start"]
