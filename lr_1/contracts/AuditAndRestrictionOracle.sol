// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAuditAndRestrictionOracle
 * @dev Специфікація інтерфейсу фіксації аномалій, аудиту та 2FA TOTP розблокування.
 * Спроєктовано в межах Лабораторної роботи № 1.
 * Повна реалізація логіки та оптимізація газу заплановані на ЛР 2.
 */
interface IAuditAndRestrictionOracle {
    function restrictUser(address user, string calldata reason, bytes32 anomalyEvidenceHash) external returns (uint256);
    function unrestrictWithTOTP(address user, uint256 totpTimestamp, bytes calldata signature) external;
    function logAccessAttempt(address user, bytes32 resourceId, bool granted, bytes32 sessionHash) external;
    function getIncident(uint256 incidentId) external view returns (
        uint256 id,
        address user,
        uint256 timestamp,
        string memory reason,
        bytes32 evidenceHash
    );

    event AnomalyDetectedAndRestricted(uint256 indexed incidentId, address indexed user, string reason);
    event UserUnrestrictedByAdmin(uint256 indexed incidentId, address indexed user, address indexed admin);
    event AuditRecordLogged(address indexed user, bytes32 indexed resourceId, bool granted);

    error NotOwner();
    error NotOracle();
    error NotSecurityAdmin();
    error InvalidAddress();
    error IncidentNotFound();
    error IncidentAlreadyResolved();
    error UserNotCurrentlyRestricted();
    error InvalidTOTPProof();
    error ProofAlreadyUsed();
}
