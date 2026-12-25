// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IAccessControlManager} from "./interfaces/IAccessControlManager.sol";

contract AccessControlManager is AccessControl, Pausable, IAccessControlManager {
    bytes32 public constant REQUEST_MANAGER_ROLE = keccak256("REQUEST_MANAGER_ROLE");
    bytes32 public constant ORACLE_CONTRACT_ROLE = keccak256("ORACLE_CONTRACT_ROLE");
    bytes32 public constant SECURITY_ADMIN_ROLE = keccak256("SECURITY_ADMIN_ROLE");

    uint64 public constant MAX_ACCESS_DURATION = 30 days;

    struct UserPermission {
        uint64 expirationTimestamp;
        bool isActive;
    }

    mapping(address => mapping(bytes32 => UserPermission)) private _permissions;
    mapping(address => bool) private _restrictedUsers;
    mapping(bytes32 => address) private _resourceOwners;

    event AccessGranted(address indexed user, bytes32 indexed resourceId, uint64 expirationTimestamp);
    event AccessRevoked(address indexed user, bytes32 indexed resourceId, address indexed revokedBy);
    event UserRestricted(address indexed user, uint8 reasonCode);
    event UserUnrestricted(address indexed user);
    event ResourceOwnerSet(bytes32 indexed resourceId, address indexed owner);

    error InvalidAddress();
    error InvalidResourceId();
    error InvalidDuration();
    error UserIsRestricted(address user);
    error PermissionNotFound(address user, bytes32 resourceId);
    error NotAuthorizedToRevoke();

    /// @notice Initializes the access control manager with an admin account.
    /// @param admin Address granted DEFAULT_ADMIN_ROLE and SECURITY_ADMIN_ROLE.
    constructor(address admin) {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(SECURITY_ADMIN_ROLE, admin);
    }

    /// @notice Assigns an owner address to a specific resource identifier.
    /// @param resourceId Identifier of the resource.
    /// @param owner Address of the resource owner.
    function setResourceOwner(bytes32 resourceId, address owner) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (resourceId == bytes32(0)) revert InvalidResourceId();
        if (owner == address(0)) revert InvalidAddress();
        _resourceOwners[resourceId] = owner;
        emit ResourceOwnerSet(resourceId, owner);
    }

    /// @notice Grants time-limited access to a user for a resource.
    /// @param user Address of the user receiving access.
    /// @param resourceId Identifier of the target resource.
    /// @param durationSeconds Access validity period in seconds.
    function grantAccess(
        address user,
        bytes32 resourceId,
        uint64 durationSeconds
    ) external override onlyRole(REQUEST_MANAGER_ROLE) whenNotPaused {
        if (user == address(0)) revert InvalidAddress();
        if (resourceId == bytes32(0)) revert InvalidResourceId();
        if (durationSeconds == 0 || durationSeconds > MAX_ACCESS_DURATION) revert InvalidDuration();
        if (_restrictedUsers[user]) revert UserIsRestricted(user);

        uint64 expiration = uint64(block.timestamp) + durationSeconds;
        _permissions[user][resourceId] = UserPermission({
            expirationTimestamp: expiration,
            isActive: true
        });

        emit AccessGranted(user, resourceId, expiration);
    }

    /// @notice Revokes an active permission for a user on a resource.
    /// @param user Address of the user whose access is revoked.
    /// @param resourceId Identifier of the target resource.
    function revokeAccess(address user, bytes32 resourceId) external override whenNotPaused {
        bool authorized = hasRole(DEFAULT_ADMIN_ROLE, msg.sender)
            || hasRole(SECURITY_ADMIN_ROLE, msg.sender)
            || _resourceOwners[resourceId] == msg.sender;
        if (!authorized) revert NotAuthorizedToRevoke();

        UserPermission storage permission = _permissions[user][resourceId];
        if (!permission.isActive) revert PermissionNotFound(user, resourceId);

        permission.isActive = false;
        permission.expirationTimestamp = 0;

        emit AccessRevoked(user, resourceId, msg.sender);
    }

    /// @notice Updates the quarantine restriction flag for a user.
    /// @param user Address of the user.
    /// @param restricted True to restrict the user, false to lift restriction.
    /// @param reasonCode Numeric reason code recorded when restricting.
    function setRestrictedStatus(
        address user,
        bool restricted,
        uint8 reasonCode
    ) external override onlyRole(ORACLE_CONTRACT_ROLE) whenNotPaused {
        if (user == address(0)) revert InvalidAddress();
        _restrictedUsers[user] = restricted;

        if (restricted) {
            emit UserRestricted(user, reasonCode);
        } else {
            emit UserUnrestricted(user);
        }
    }

    /// @notice Pauses state-changing access operations in case of emergency.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Resumes paused access operations.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Checks whether a user currently holds valid, unrestricted access to a resource.
    /// @param user Address of the user.
    /// @param resourceId Identifier of the target resource.
    /// @return True if access is active, unexpired, and the user is not restricted.
    function checkAccess(address user, bytes32 resourceId) external view override returns (bool) {
        if (_restrictedUsers[user]) return false;
        UserPermission storage permission = _permissions[user][resourceId];
        return permission.isActive && block.timestamp < permission.expirationTimestamp;
    }

    /// @notice Returns the stored permission record for a user and resource.
    /// @param user Address of the user.
    /// @param resourceId Identifier of the target resource.
    /// @return isActive Whether the permission flag is active.
    /// @return expirationTimestamp Unix timestamp when the permission expires.
    function getPermission(
        address user,
        bytes32 resourceId
    ) external view returns (bool isActive, uint64 expirationTimestamp) {
        UserPermission storage permission = _permissions[user][resourceId];
        return (permission.isActive, permission.expirationTimestamp);
    }

    /// @notice Returns whether a user is currently restricted.
    /// @param user Address of the user.
    /// @return True if the user is in quarantine.
    function isRestricted(address user) external view override returns (bool) {
        return _restrictedUsers[user];
    }

    /// @notice Returns the assigned owner of a resource.
    /// @param resourceId Identifier of the target resource.
    /// @return Address of the resource owner.
    function getResourceOwner(bytes32 resourceId) external view override returns (address) {
        return _resourceOwners[resourceId];
    }
}
