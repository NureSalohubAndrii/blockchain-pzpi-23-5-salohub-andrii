// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IAccessControlManager} from "./interfaces/IAccessControlManager.sol";

contract AuditAndRestrictionOracle is AccessControl, Pausable {
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");
    bytes32 public constant SECURITY_ADMIN_ROLE = keccak256("SECURITY_ADMIN_ROLE");

    uint16 public constant MAX_ANOMALY_SCORE = 10000;
    uint64 public constant TOTP_PAST_WINDOW = 60;
    uint64 public constant TOTP_FUTURE_WINDOW = 120;

    struct AuditRecord {
        address user;
        uint64 timestamp;
        uint16 anomalyScore;
        uint8 reasonCode;
        bool resolved;
        bytes32 modelVersion;
        bytes32 inputDataHash;
    }

    struct AuditBatch {
        bytes32 merkleRoot;
        uint64 fromTimestamp;
        uint64 toTimestamp;
        uint32 recordCount;
    }

    struct ModelVersionInfo {
        bytes32 modelType;
        uint64 registeredAt;
        bool active;
    }

    IAccessControlManager public immutable accessControlManager;
    address public currentOracle;
    address public totpVerifierSigner;
    bytes32 public activeModelVersion;

    uint256 private _incidentCounter;
    uint256 private _batchCounter;
    mapping(uint256 => AuditRecord) private _incidents;
    mapping(uint256 => AuditBatch) private _auditBatches;
    mapping(bytes32 => bool) private _usedTotpProofs;
    mapping(bytes32 => ModelVersionInfo) private _registeredModels;
    bytes32[] private _modelVersionHistory;

    event AnomalyDetectedAndRestricted(
        uint256 indexed incidentId,
        address indexed user,
        uint8 reasonCode,
        uint16 anomalyScore,
        bytes32 modelVersion,
        bytes32 inputDataHash
    );
    event UserUnrestrictedByAdmin(
        uint256 indexed incidentId,
        address indexed user,
        address indexed admin
    );
    event AuditBatchAnchored(
        uint256 indexed batchId,
        bytes32 indexed merkleRoot,
        uint32 recordCount,
        uint64 fromTimestamp,
        uint64 toTimestamp
    );
    event OracleReplaced(address indexed oldOracle, address indexed newOracle);
    event TotpSignerReplaced(address indexed oldSigner, address indexed newSigner);
    event ModelVersionRegistered(bytes32 indexed modelVersion, bytes32 modelType, uint64 registeredAt);

    error InvalidAddress();
    error InvalidReasonCode();
    error InvalidAnomalyScore();
    error InvalidModelMetadata();
    error ModelVersionNotRegistered(bytes32 modelVersion);
    error ModelVersionAlreadyRegistered(bytes32 modelVersion);
    error UserAlreadyRestricted(address user);
    error IncidentNotFound();
    error IncidentAlreadyResolved();
    error IncidentUserMismatch();
    error UserNotCurrentlyRestricted();
    error TOTPWindowExpired();
    error ProofAlreadyUsed();
    error InvalidTOTPProof();
    error InvalidMerkleRoot();
    error InvalidRecordCount();
    error InvalidTimeRange();
    error BatchNotFound();
    error SameAddress();

    /// @notice Initializes the audit and restriction oracle contract.
    /// @param admin Address granted DEFAULT_ADMIN_ROLE and SECURITY_ADMIN_ROLE.
    /// @param oracle Address granted ORACLE_ROLE.
    /// @param totpSigner Address of the isolated 2FA TOTP signing service.
    /// @param accessControlManagerAddress Address of the AccessControlManager contract.
    constructor(
        address admin,
        address oracle,
        address totpSigner,
        address accessControlManagerAddress
    ) {
        if (
            admin == address(0)
                || oracle == address(0)
                || totpSigner == address(0)
                || accessControlManagerAddress == address(0)
        ) {
            revert InvalidAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(SECURITY_ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, oracle);
        currentOracle = oracle;
        totpVerifierSigner = totpSigner;
        accessControlManager = IAccessControlManager(accessControlManagerAddress);
    }

    /// @notice Registers a new model version and makes it active.
    /// @param modelVersion Keccak256 hash of the exported ONNX model file.
    /// @param modelType Short text label of the model type.
    function registerModelVersion(
        bytes32 modelVersion,
        bytes32 modelType
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (modelVersion == bytes32(0) || modelType == bytes32(0)) revert InvalidModelMetadata();
        if (_registeredModels[modelVersion].active) revert ModelVersionAlreadyRegistered(modelVersion);

        uint64 nowTs = uint64(block.timestamp);
        _registeredModels[modelVersion] = ModelVersionInfo({
            modelType: modelType,
            registeredAt: nowTs,
            active: true
        });
        _modelVersionHistory.push(modelVersion);
        activeModelVersion = modelVersion;

        emit ModelVersionRegistered(modelVersion, modelType, nowTs);
    }

    /// @notice Records an ML anomaly incident and places the user into quarantine.
    /// @param user Address of the anomalous user.
    /// @param reasonCode Numeric anomaly reason code.
    /// @param anomalyScore Anomaly score in basis points (0..10000).
    /// @param modelVersion Encoded version identifier of the anomaly detection model.
    /// @param inputDataHash Keccak256 hash of off-chain telemetry evidence.
    /// @return incidentId Identifier of the created incident record.
    function restrictUser(
        address user,
        uint8 reasonCode,
        uint16 anomalyScore,
        bytes32 modelVersion,
        bytes32 inputDataHash
    ) external onlyRole(ORACLE_ROLE) whenNotPaused returns (uint256 incidentId) {
        if (user == address(0)) revert InvalidAddress();
        if (reasonCode == 0) revert InvalidReasonCode();
        if (anomalyScore > MAX_ANOMALY_SCORE) revert InvalidAnomalyScore();
        if (modelVersion == bytes32(0) || inputDataHash == bytes32(0)) revert InvalidModelMetadata();
        if (!_registeredModels[modelVersion].active) revert ModelVersionNotRegistered(modelVersion);
        if (accessControlManager.isRestricted(user)) revert UserAlreadyRestricted(user);

        unchecked {
            incidentId = ++_incidentCounter;
        }

        _incidents[incidentId] = AuditRecord({
            user: user,
            timestamp: uint64(block.timestamp),
            anomalyScore: anomalyScore,
            reasonCode: reasonCode,
            resolved: false,
            modelVersion: modelVersion,
            inputDataHash: inputDataHash
        });

        emit AnomalyDetectedAndRestricted(
            incidentId,
            user,
            reasonCode,
            anomalyScore,
            modelVersion,
            inputDataHash
        );
        accessControlManager.setRestrictedStatus(user, true, reasonCode);
    }

    /// @notice Lifts a user's quarantine restriction after verifying a 2FA TOTP ECDSA proof.
    /// @param incidentId Identifier of the incident being resolved.
    /// @param user Address of the restricted user.
    /// @param totpTimestamp Timestamp signed by the isolated TOTP verifier service.
    /// @param signature ECDSA signature over the domain-separated proof hash.
    function unrestrictWithTOTP(
        uint256 incidentId,
        address user,
        uint64 totpTimestamp,
        bytes calldata signature
    ) external onlyRole(SECURITY_ADMIN_ROLE) whenNotPaused {
        AuditRecord storage incident = _incidents[incidentId];
        if (incident.user == address(0)) revert IncidentNotFound();
        if (incident.resolved) revert IncidentAlreadyResolved();
        if (incident.user != user) revert IncidentUserMismatch();
        if (!accessControlManager.isRestricted(user)) revert UserNotCurrentlyRestricted();

        if (
            totpTimestamp + TOTP_PAST_WINDOW < block.timestamp
                || totpTimestamp > block.timestamp + TOTP_FUTURE_WINDOW
        ) {
            revert TOTPWindowExpired();
        }

        bytes32 proofHash = keccak256(
            abi.encode(block.chainid, address(this), incidentId, user, msg.sender, totpTimestamp)
        );
        if (_usedTotpProofs[proofHash]) revert ProofAlreadyUsed();

        bytes32 ethSignedHash = MessageHashUtils.toEthSignedMessageHash(proofHash);
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(ethSignedHash, signature);
        if (err != ECDSA.RecoverError.NoError || recovered != totpVerifierSigner) {
            revert InvalidTOTPProof();
        }

        _usedTotpProofs[proofHash] = true;
        incident.resolved = true;

        emit UserUnrestrictedByAdmin(incidentId, user, msg.sender);
        accessControlManager.setRestrictedStatus(user, false, 0);
    }

    /// @notice Anchors a Merkle root summarizing an off-chain batch of audit logs.
    /// @param merkleRoot Merkle root of the off-chain log batch.
    /// @param recordCount Number of audit records in the batch.
    /// @param fromTimestamp Start timestamp of the log window.
    /// @param toTimestamp End timestamp of the log window.
    /// @return batchId Identifier of the anchored audit batch.
    function anchorAuditBatch(
        bytes32 merkleRoot,
        uint32 recordCount,
        uint64 fromTimestamp,
        uint64 toTimestamp
    ) external onlyRole(ORACLE_ROLE) whenNotPaused returns (uint256 batchId) {
        if (merkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (recordCount == 0) revert InvalidRecordCount();
        if (fromTimestamp > toTimestamp || toTimestamp > block.timestamp) revert InvalidTimeRange();

        unchecked {
            batchId = ++_batchCounter;
        }

        _auditBatches[batchId] = AuditBatch({
            merkleRoot: merkleRoot,
            fromTimestamp: fromTimestamp,
            toTimestamp: toTimestamp,
            recordCount: recordCount
        });

        emit AuditBatchAnchored(batchId, merkleRoot, recordCount, fromTimestamp, toTimestamp);
    }

    /// @notice Verifies membership of a hashed off-chain audit record against an anchored Merkle root.
    /// @param batchId Identifier of the anchored audit batch.
    /// @param leaf Keccak256 hash of the audit log record.
    /// @param proof Merkle proof sibling hashes.
    /// @return True if the leaf belongs to the anchored batch.
    function verifyAuditLeaf(
        uint256 batchId,
        bytes32 leaf,
        bytes32[] calldata proof
    ) external view returns (bool) {
        AuditBatch storage batch = _auditBatches[batchId];
        if (batch.merkleRoot == bytes32(0)) revert BatchNotFound();
        return MerkleProof.verifyCalldata(proof, batch.merkleRoot, leaf);
    }

    /// @notice Atomically replaces the active oracle address.
    /// @param newOracle New address to receive ORACLE_ROLE.
    function replaceOracle(address newOracle) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newOracle == address(0)) revert InvalidAddress();
        if (newOracle == currentOracle) revert SameAddress();

        address oldOracle = currentOracle;
        _revokeRole(ORACLE_ROLE, oldOracle);
        _grantRole(ORACLE_ROLE, newOracle);
        currentOracle = newOracle;

        emit OracleReplaced(oldOracle, newOracle);
    }

    /// @notice Replaces the isolated 2FA TOTP verifier signer address.
    /// @param newSigner New TOTP verifier signer address.
    function replaceTotpSigner(address newSigner) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newSigner == address(0)) revert InvalidAddress();
        if (newSigner == totpVerifierSigner) revert SameAddress();

        address oldSigner = totpVerifierSigner;
        totpVerifierSigner = newSigner;

        emit TotpSignerReplaced(oldSigner, newSigner);
    }

    /// @notice Pauses restriction and anchoring operations in case of emergency.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Resumes paused oracle operations.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Returns an anomaly incident record by identifier.
    /// @param incidentId Identifier of the incident.
    /// @return Stored AuditRecord struct.
    function getIncident(uint256 incidentId) external view returns (AuditRecord memory) {
        AuditRecord memory record = _incidents[incidentId];
        if (record.user == address(0)) revert IncidentNotFound();
        return record;
    }

    /// @notice Returns an anchored audit batch record by identifier.
    /// @param batchId Identifier of the audit batch.
    /// @return Stored AuditBatch struct.
    function getAuditBatch(uint256 batchId) external view returns (AuditBatch memory) {
        AuditBatch memory batch = _auditBatches[batchId];
        if (batch.merkleRoot == bytes32(0)) revert BatchNotFound();
        return batch;
    }

    /// @notice Checks whether a specific TOTP proof hash has already been consumed.
    /// @param proofHash Domain-separated TOTP proof hash.
    /// @return True if the proof hash was already used.
    function isTotpProofUsed(bytes32 proofHash) external view returns (bool) {
        return _usedTotpProofs[proofHash];
    }

    /// @notice Returns the total number of recorded anomaly incidents.
    /// @return Current incident counter value.
    function incidentCount() external view returns (uint256) {
        return _incidentCounter;
    }

    /// @notice Returns the total number of anchored audit batches.
    /// @return Current audit batch counter value.
    function batchCount() external view returns (uint256) {
        return _batchCounter;
    }

    /// @notice Checks whether a model version is registered.
    /// @param modelVersion Keccak256 hash of the model file.
    /// @return True if the version is registered.
    function isModelRegistered(bytes32 modelVersion) external view returns (bool) {
        return _registeredModels[modelVersion].active;
    }

    /// @notice Returns registration details of a model version.
    /// @param modelVersion Keccak256 hash of the model file.
    /// @return Stored ModelVersionInfo struct.
    function getModelVersion(bytes32 modelVersion) external view returns (ModelVersionInfo memory) {
        return _registeredModels[modelVersion];
    }

    /// @notice Returns all registered model versions in registration order.
    /// @return Array of model file hashes.
    function getModelVersionHistory() external view returns (bytes32[] memory) {
        return _modelVersionHistory;
    }
}
