export const openApiSpec = {
  openapi: "3.0.3",
  info: {
    title: "Adaptive Access Control API",
    version: "3.0.0",
    description:
      "TypeScript + Express + Viem + ONNX Runtime Node + otpauth backend for ML Adaptive Access Control integrated with Ethereum Smart Contracts.",
  },
  components: {
    schemas: {
      FeatureVector: {
        type: "object",
        required: [
          "RESOURCE",
          "MGR_ID",
          "ROLE_ROLLUP_1",
          "ROLE_ROLLUP_2",
          "ROLE_DEPTNAME",
          "ROLE_TITLE",
          "ROLE_FAMILY_DESC",
          "ROLE_FAMILY",
          "ROLE_CODE",
        ],
        properties: {
          RESOURCE: { type: "integer", minimum: 0, example: 39353 },
          MGR_ID: { type: "integer", minimum: 0, example: 85475 },
          ROLE_ROLLUP_1: { type: "integer", minimum: 0, example: 117961 },
          ROLE_ROLLUP_2: { type: "integer", minimum: 0, example: 118300 },
          ROLE_DEPTNAME: { type: "integer", minimum: 0, example: 123472 },
          ROLE_TITLE: { type: "integer", minimum: 0, example: 117905 },
          ROLE_FAMILY_DESC: { type: "integer", minimum: 0, example: 117906 },
          ROLE_FAMILY: { type: "integer", minimum: 0, example: 290919 },
          ROLE_CODE: { type: "integer", minimum: 0, example: 117908 },
        },
      },
      TelemetryRequest: {
        type: "object",
        required: ["user_address", "hour", "requests_per_hour", "unique_resources", "failed_ratio", "is_new_device"],
        properties: {
          user_address: { type: "string", example: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" },
          hour: { type: "number", minimum: 0, maximum: 24, example: 3 },
          requests_per_hour: { type: "integer", minimum: 0, maximum: 1000, example: 145 },
          unique_resources: { type: "integer", minimum: 0, maximum: 500, example: 34 },
          failed_ratio: { type: "number", minimum: 0, maximum: 1, example: 0.72 },
          is_new_device: { type: "integer", minimum: 0, maximum: 1, example: 1 },
          trigger_onchain: { type: "boolean", default: true, example: false },
        },
      },
      IntegrityVerifyRequest: {
        type: "object",
        properties: {
          request_id: { type: "integer", nullable: true, example: 1 },
          incident_id: { type: "integer", nullable: true },
          expected_hash: { type: "string", nullable: true },
          raw_json: { type: "string", nullable: true },
          evidence_hash: { type: "string", nullable: true },
        },
      },
      TotpVerifyRequest: {
        type: "object",
        required: ["code", "incident_id", "user_address", "admin_address"],
        properties: {
          code: { type: "string", example: "123456" },
          incident_id: { type: "integer", example: 1 },
          user_address: { type: "string", example: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" },
          admin_address: { type: "string", example: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" },
          totp_timestamp: { type: "integer", nullable: true },
        },
      },
    },
  },
  paths: {
    "/api/health": {
      get: { summary: "System health and blockchain connectivity", tags: ["System"], responses: { "200": { description: "OK" } } },
    },
    "/api/config": {
      get: { summary: "Deployment addresses, RPC URL and resource catalog", tags: ["System"], responses: { "200": { description: "OK" } } },
    },
    "/api/resources": {
      get: { summary: "List corporate resources and risk presets", tags: ["Catalog"], responses: { "200": { description: "OK" } } },
    },
    "/api/requests/profile": {
      post: {
        summary: "Attach off-chain feature vector for upcoming request",
        tags: ["Requests"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["applicant", "resource_id", "features"],
                properties: {
                  applicant: { type: "string", example: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" },
                  resource_id: { type: "string", example: "0x5f12a9c831b568d943cac7725194444c471af240445e7c2528546b7a2fa18c60" },
                  features: { $ref: "#/components/schemas/FeatureVector" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Saved" }, "422": { description: "Validation error" } },
      },
    },
    "/api/predict": {
      post: {
        summary: "Run ONNX HistGradientBoosting inference with local feature explanation",
        tags: ["ML"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/FeatureVector" },
            },
          },
        },
        responses: { "200": { description: "Prediction result" }, "422": { description: "Validation error" } },
      },
    },
    "/api/decisions": {
      get: { summary: "List off-chain ML decision records", tags: ["Decisions"], responses: { "200": { description: "OK" } } },
    },
    "/api/decisions/{request_id}": {
      get: {
        summary: "Get combined off-chain and on-chain decision details",
        tags: ["Decisions"],
        parameters: [{ name: "request_id", in: "path", required: true, schema: { type: "integer" }, example: 1 }],
        responses: { "200": { description: "OK" }, "404": { description: "Not found" } },
      },
    },
    "/api/evidence/{evidence_hash}": {
      get: {
        summary: "Download canonical off-chain JSON evidence by keccak256 hash",
        tags: ["Integrity"],
        parameters: [{ name: "evidence_hash", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "OK" }, "404": { description: "Not found" } },
      },
    },
    "/api/integrity/verify": {
      post: {
        summary: "Verify keccak256 integrity of off-chain evidence against on-chain hash",
        tags: ["Integrity"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/IntegrityVerifyRequest" },
            },
          },
        },
        responses: { "200": { description: "Verification result" }, "404": { description: "Evidence not found" } },
      },
    },
    "/api/telemetry/check": {
      post: {
        summary: "Evaluate session telemetry via ONNX IsolationForest and optionally restrict user on-chain",
        tags: ["Anomaly Detection"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/TelemetryRequest" },
            },
          },
        },
        responses: { "200": { description: "OK" }, "422": { description: "Validation error" } },
      },
    },
    "/api/totp/info": {
      get: { summary: "TOTP issuer info; secret URI and current code only when TOTP_DEMO=true", tags: ["2FA TOTP"], responses: { "200": { description: "OK" } } },
    },
    "/api/totp/verify": {
      post: {
        summary: "Validate 6-digit TOTP code and sign on-chain ECDSA unrestrict proof",
        tags: ["2FA TOTP"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/TotpVerifyRequest" },
            },
          },
        },
        responses: { "200": { description: "Signed proof" }, "401": { description: "Invalid TOTP code" } },
      },
    },
    "/api/audit": {
      get: { summary: "Combined on-chain and off-chain audit trail", tags: ["Audit"], responses: { "200": { description: "OK" } } },
    },
    "/api/tx/{hash}": {
      get: {
        summary: "Read a transaction receipt from the blockchain",
        tags: ["Audit"],
        parameters: [{ name: "hash", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "OK" }, "404": { description: "Not found" }, "422": { description: "Validation error" }, "503": { description: "Blockchain not connected" } },
      },
    },
    "/api/models": {
      get: { summary: "ML metrics summary and on-chain registered model versions", tags: ["ML"], responses: { "200": { description: "OK" } } },
    },
    "/api/monitor/status": {
      get: { summary: "Real-time blockchain and oracle heartbeat status", tags: ["Monitoring"], responses: { "200": { description: "OK" } } },
    },
    "/api/monitor/events": {
      get: { summary: "Recent smart contract events and oracle log entries", tags: ["Monitoring"], responses: { "200": { description: "OK" } } },
    },
    "/api/drift": {
      get: {
        summary: "Data drift detection (PSI and KS statistic)",
        tags: ["Monitoring"],
        parameters: [
          {
            name: "simulate_drift",
            in: "query",
            required: false,
            schema: { type: "boolean", default: false },
          },
        ],
        responses: { "200": { description: "OK" } },
      },
    },
  },
};
