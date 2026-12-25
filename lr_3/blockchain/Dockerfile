FROM node:22-bookworm-slim
WORKDIR /app/blockchain
COPY blockchain/package.json ./
RUN npm install --no-audit --no-fund && npm cache clean --force
COPY blockchain ./
COPY ml/artifacts /app/ml/artifacts
RUN npx hardhat compile
ENV HARDHAT_DISABLE_TELEMETRY_PROMPT=true
EXPOSE 8545
CMD ["sh", "-c", "npx hardhat node --hostname 0.0.0.0 --port 8545 & sleep 5 && npx hardhat run scripts/deploy.ts --network localhost && wait"]
