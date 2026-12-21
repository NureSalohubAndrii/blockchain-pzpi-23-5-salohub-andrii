// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAuditAndRestrictionOracle
 * @dev Специфікація інтерфейсу фіксації аномалій, періодичного якоріння аудит-логів (Merkle Batching)
 * та розблокування з двофакторною перевіркою (гаманець Security Admin + криптографічний підпис TOTP-сервісу).
 * Спроєктовано в межах Лабораторної роботи № 1. Повна реалізація — ЛР 2.
 */
interface IAuditAndRestrictionOracle {
    function restrictUser(address user, uint8 reasonCode, bytes32 anomalyEvidenceHash) external returns (uint256);
    function unrestrictWithTOTP(uint256 incidentId, address user, uint256 totpTimestamp, bytes calldata signature) external;
    function anchorAuditBatch(bytes32 merkleRoot, uint32 recordCount, uint64 fromTimestamp, uint64 toTimestamp) external returns (uint256);
    function getIncident(uint256 incidentId) external view returns (
        uint256 id,
        address user,
        uint256 timestamp,
        uint8 reasonCode,
        bytes32 evidenceHash,
        bool resolved
    );

    event AnomalyDetectedAndRestricted(uint256 indexed incidentId, address indexed user, uint8 reasonCode, bytes32 evidenceHash);
    event UserUnrestrictedByAdmin(uint256 indexed incidentId, address indexed user, address indexed admin);
    event AuditBatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint32 recordCount);

    error NotAdmin();
    error NotOracle();
    error NotSecurityAdmin();
    error InvalidAddress();
    error IncidentNotFound();
    error IncidentAlreadyResolved();
    error UserNotCurrentlyRestricted();
    error InvalidTOTPProof();
    error ProofAlreadyUsed();
    error TOTPWindowExpired();
}
