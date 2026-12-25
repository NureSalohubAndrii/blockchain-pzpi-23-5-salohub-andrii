FROM node:20-alpine
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci && npm cache clean --force
COPY frontend ./
EXPOSE 5173
CMD ["npm", "run", "dev"]
