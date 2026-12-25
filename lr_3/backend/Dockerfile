FROM node:22-bookworm-slim
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci && npm cache clean --force
COPY backend /app/backend
COPY oracle /app/oracle
COPY ml/artifacts /app/ml/artifacts
COPY ml/MODEL_CARD.md /app/ml/MODEL_CARD.md
EXPOSE 8000
CMD ["npm", "run", "dev"]
