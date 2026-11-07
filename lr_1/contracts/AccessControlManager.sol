// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAccessControlManager
 * @dev Специфікація інтерфейсу смарт-контракту керування ролями та правами з TTL.
 * Спроєктовано в межах Лабораторної роботи № 1.
 * Повна реалізація логіки та оптимізація газу заплановані на ЛР 2.
 */
interface IAccessControlManager {
    function grantAccess(address user, bytes32 resourceId, uint256 durationSeconds) external;
    function revokeAccess(address user, bytes32 resourceId) external;
    function setRestrictedStatus(address user, bool isRestricted, string calldata reason) external;
    function checkAccess(address user, bytes32 resourceId) external view returns (bool);
    function isRestricted(address user) external view returns (bool);

    event AccessGranted(address indexed user, bytes32 indexed resourceId, uint256 expirationTimestamp);
    event AccessRevoked(address indexed user, bytes32 indexed resourceId);
    event UserRestricted(address indexed user, string reason);
    event UserUnrestricted(address indexed user);

    error NotOwner();
    error NotOracleOrOwner();
    error UserIsRestricted(address user);
    error PermissionExpired(address user, bytes32 resourceId);
    error PermissionNotFound(address user, bytes32 resourceId);
    error InvalidAddress();
}
