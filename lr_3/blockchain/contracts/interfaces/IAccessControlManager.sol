// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IAccessControlManager {
    function grantAccess(address user, bytes32 resourceId, uint64 durationSeconds) external;
    function revokeAccess(address user, bytes32 resourceId) external;
    function setRestrictedStatus(address user, bool restricted, uint8 reasonCode) external;
    function checkAccess(address user, bytes32 resourceId) external view returns (bool);
    function isRestricted(address user) external view returns (bool);
    function getResourceOwner(bytes32 resourceId) external view returns (address);
}
