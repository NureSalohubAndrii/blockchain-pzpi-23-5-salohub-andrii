// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title ICreatorRegistry
 * @notice Інтерфейс реєстру авторів краудфандингових кампаній
 */
interface ICreatorRegistry {
    struct CreatorProfile {
        bool isRegistered;
        bool isVerified;
        uint32 registeredAt;
        string metadataURI;
    }

    event CreatorRegistered(address indexed creator, string metadataURI);
    event CreatorVerified(address indexed creator, address indexed verifier);
    event CreatorSuspended(address indexed creator, address indexed admin);

    error CreatorAlreadyRegistered();
    error CreatorNotRegistered();
    error CreatorNotVerified();
    error InvalidCreatorAddress();

    function registerCreator(string calldata metadataURI) external;
    function verifyCreator(address creator) external;
    function suspendCreator(address creator) external;
    function isCreatorVerified(address creator) external view returns (bool);
    function getCreatorProfile(address creator) external view returns (CreatorProfile memory);
}
