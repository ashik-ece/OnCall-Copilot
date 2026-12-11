FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:web
# The one directory the evaluation writes to.
RUN mkdir -p evals/results && chown node:node evals/results
USER node
