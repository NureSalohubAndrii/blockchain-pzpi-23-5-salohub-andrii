// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAccessRequestManager
 * @dev Специфікація інтерфейсу смарт-контракту управління заявками та рекомендаціями ШІ.
 * Причини відхилення зберігаються у вигляді хешу (reasonHash) для мінімізації витоку метаданих та економії газу.
 * Спроєктовано в межах Лабораторної роботи № 1. Повна реалізація — ЛР 2.
 */
interface IAccessRequestManager {
    function submitRequest(bytes32 resourceId, uint256 durationSeconds) external returns (uint256);
    function attachRecommendation(uint256 reqId, uint8 rec, uint16 score, bytes32 evidenceHash) external;
    function approveRequest(uint256 requestId) external;
    function rejectRequest(uint256 requestId, bytes32 reasonHash) external;
    function getRequest(uint256 requestId) external view returns (
        uint256 id,
        address applicant,
        bytes32 resourceId,
        uint256 durationSeconds,
        uint8 status,
        uint8 recommendation,
        uint16 confidenceScore,
        bytes32 evidenceHash
    );

    event RequestSubmitted(uint256 indexed requestId, address indexed applicant, bytes32 indexed resourceId);
    event RecommendationAttached(uint256 indexed requestId, uint8 recommendation, uint16 confidenceScore);
    event RequestApproved(uint256 indexed requestId, address indexed approver);
    event RequestRejected(uint256 indexed requestId, bytes32 reasonHash);

    error NotAdmin();
    error NotOracle();
    error NotResourceOwner();
    error RequestNotFound();
    error InvalidStateForOperation();
    error ApplicantIsRestricted();
    error ResourceHasNoOwner();
    error ZeroAddress();
}
