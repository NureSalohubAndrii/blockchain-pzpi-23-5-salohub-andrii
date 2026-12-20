// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IAccessControlManager {
    /// @notice Grants time-limited access to a user for a resource.
    /// @param user Address of the user receiving access.
    /// @param resourceId Identifier of the target resource.
    /// @param durationSeconds Access validity period in seconds.
    function grantAccess(address user, bytes32 resourceId, uint64 durationSeconds) external;

    /// @notice Revokes an active permission for a user on a resource.
    /// @param user Address of the user whose access is revoked.
    /// @param resourceId Identifier of the target resource.
    function revokeAccess(address user, bytes32 resourceId) external;

    /// @notice Updates the quarantine restriction flag for a user.
    /// @param user Address of the user.
    /// @param restricted True to restrict the user, false to lift restriction.
    /// @param reasonCode Numeric reason code when restricting.
    function setRestrictedStatus(address user, bool restricted, uint8 reasonCode) external;

    /// @notice Checks whether a user currently holds valid, unrestricted access to a resource.
    /// @param user Address of the user.
    /// @param resourceId Identifier of the target resource.
    /// @return True if access is active, unexpired, and the user is not restricted.
    function checkAccess(address user, bytes32 resourceId) external view returns (bool);

    /// @notice Returns whether a user is currently restricted.
    /// @param user Address of the user.
    /// @return True if the user is in quarantine.
    function isRestricted(address user) external view returns (bool);

    /// @notice Returns the assigned owner of a resource.
    /// @param resourceId Identifier of the target resource.
    /// @return Address of the resource owner.
    function getResourceOwner(bytes32 resourceId) external view returns (address);
}
