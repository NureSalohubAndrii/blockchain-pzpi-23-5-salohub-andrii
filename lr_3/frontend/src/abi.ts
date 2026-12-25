import { parseAbi } from "viem";

export const ACM_ABI = parseAbi([
  "function checkAccess(address user, bytes32 resourceId) view returns (bool)",
  "function getPermission(address user, bytes32 resourceId) view returns (bool isActive, uint64 expirationTimestamp)",
  "function isRestricted(address user) view returns (bool)",
  "function getResourceOwner(bytes32 resourceId) view returns (address)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function SECURITY_ADMIN_ROLE() view returns (bytes32)",
  "function revokeAccess(address user, bytes32 resourceId)",
  "function paused() view returns (bool)",
]);

export const ARM_ABI = parseAbi([
  "function submitRequest(bytes32 resourceId, uint64 durationSeconds) returns (uint256)",
  "function approveRequest(uint256 requestId)",
  "function rejectRequest(uint256 requestId, bytes32 reasonHash)",
  "function cancelRequest(uint256 requestId)",
  "function getRequest(uint256 requestId) view returns ((address applicant, uint64 durationSeconds, uint8 status, uint8 recommendation, uint16 confidenceScore, uint64 createdAt, uint64 deadline, bytes32 resourceId, bytes32 modelVersion, bytes32 inputDataHash, bytes32 reasonHash))",
  "function requestCount() view returns (uint256)",
  "function activeModelVersion() view returns (bytes32)",
  "function getModelVersionHistory() view returns (bytes32[])",
  "function getModelVersion(bytes32 modelVersion) view returns ((bytes32 modelType, uint64 registeredAt, bool active))",
  "error InvalidResourceId()",
  "error ResourceHasNoOwner()",
  "error InvalidDuration()",
  "error ApplicantIsRestricted()",
  "error RequestNotFound()",
  "error InvalidStateTransition(uint8 current, uint8 expected)",
  "error RequestDeadlinePassed()",
  "error NotResourceOwner()",
  "error NotApplicant()",
  "error ModelVersionNotRegistered(bytes32 modelVersion)",
]);

export const AUDIT_ABI = parseAbi([
  "function unrestrictWithTOTP(uint256 incidentId, address user, uint64 totpTimestamp, bytes signature)",
  "function getIncident(uint256 incidentId) view returns ((address user, uint64 timestamp, uint16 anomalyScore, uint8 reasonCode, bool resolved, bytes32 modelVersion, bytes32 inputDataHash))",
  "function incidentCount() view returns (uint256)",
  "function activeModelVersion() view returns (bytes32)",
  "function getModelVersionHistory() view returns (bytes32[])",
  "function getModelVersion(bytes32 modelVersion) view returns ((bytes32 modelType, uint64 registeredAt, bool active))",
  "error IncidentNotFound()",
  "error IncidentAlreadyResolved()",
  "error UserNotCurrentlyRestricted()",
  "error TOTPWindowExpired()",
  "error ProofAlreadyUsed()",
  "error InvalidTOTPProof()",
]);

export const REQUEST_STATUS_NAMES = [
  "NONE",
  "PENDING",
  "RECOMMENDED",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
];

export const RECOMMENDATION_NAMES = ["NONE", "APPROVE", "REJECT"];
