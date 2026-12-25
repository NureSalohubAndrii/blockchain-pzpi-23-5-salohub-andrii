// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IAccessControlManager
 * @dev Специфікація інтерфейсу смарт-контракту керування ролями та правами з TTL.
 * Адміністративні зміни конфігурації передбачається виконувати через Multi-Sig (наприклад, 2-of-3).
 * Спроєктовано в межах Лабораторної роботи № 1. Повна реалізація — ЛР 2.
 */
interface IAccessControlManager {
    function setResourceOwner(bytes32 resourceId, address owner) external;
    function grantAccess(address user, bytes32 resourceId, uint256 durationSeconds) external;
    function revokeAccess(address user, bytes32 resourceId) external;
    function setRestrictedStatus(address user, bool isRestricted, uint8 reasonCode) external;
    function checkAccess(address user, bytes32 resourceId) external view returns (bool);
    function isRestricted(address user) external view returns (bool);
    function getResourceOwner(bytes32 resourceId) external view returns (address);

    event ResourceOwnerSet(bytes32 indexed resourceId, address indexed owner);
    event AccessGranted(address indexed user, bytes32 indexed resourceId, uint256 expirationTimestamp);
    event AccessRevoked(address indexed user, bytes32 indexed resourceId);
    event UserRestricted(address indexed user, uint8 reasonCode);
    event UserUnrestricted(address indexed user);

    error NotAdmin();
    error NotAuthorizedCaller();
    error UserIsRestricted(address user);
    error PermissionNotFound(address user, bytes32 resourceId);
    error InvalidAddress();
    error InvalidDuration();
}
