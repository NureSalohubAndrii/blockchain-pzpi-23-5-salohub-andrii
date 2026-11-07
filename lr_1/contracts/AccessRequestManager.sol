// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAccessRequestManager
 * @dev Специфікація інтерфейсу смарт-контракту управління заявками та рекомендаціями ШІ.
 * Спроєктовано в межах Лабораторної роботи № 1.
 * Повна реалізація логіки та оптимізація газу заплановані на ЛР 2.
 */
interface IAccessRequestManager {
    function submitRequest(bytes32 resourceId, uint256 durationSeconds) external returns (uint256);
    function attachRecommendation(uint256 reqId, uint8 rec, uint16 score, bytes32 evidenceHash) external;
    function approveRequest(uint256 requestId) external;
    function rejectRequest(uint256 requestId, string calldata reason) external;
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
    event RequestRejected(uint256 indexed requestId, string reason);

    error NotOwner();
    error NotOracle();
    error NotResourceOwner();
    error RequestNotFound();
    error InvalidStateForOperation();
    error ApplicantIsRestricted();
    error ZeroAddress();
}
