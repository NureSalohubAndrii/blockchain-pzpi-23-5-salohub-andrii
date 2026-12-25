// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IAccessControlManager} from "./interfaces/IAccessControlManager.sol";

contract AccessRequestManager is AccessControl, Pausable {
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");

    uint16 public constant MAX_CONFIDENCE_SCORE = 10000;
    uint64 public constant MAX_ACCESS_DURATION = 30 days;
    uint64 public constant MIN_VALIDITY_PERIOD = 1 hours;
    uint64 public constant MAX_VALIDITY_PERIOD = 30 days;

    enum RequestStatus {
        NONE,
        PENDING,
        RECOMMENDED,
        APPROVED,
        REJECTED,
        EXPIRED,
        CANCELLED
    }

    enum Recommendation {
        NONE,
        APPROVE,
        REJECT
    }

    struct Request {
        address applicant;
        uint64 durationSeconds;
        RequestStatus status;
        Recommendation recommendation;
        uint16 confidenceScore;
        uint64 createdAt;
        uint64 deadline;
        bytes32 resourceId;
        bytes32 modelVersion;
        bytes32 inputDataHash;
        bytes32 reasonHash;
    }

    struct ModelVersionInfo {
        bytes32 modelType;
        uint64 registeredAt;
        bool active;
    }

    IAccessControlManager public immutable accessControlManager;
    address public currentOracle;
    uint64 public requestValidityPeriod;
    bytes32 public activeModelVersion;

    uint256 private _requestCounter;
    mapping(uint256 => Request) private _requests;
    mapping(bytes32 => ModelVersionInfo) private _registeredModels;
    bytes32[] private _modelVersionHistory;

    event RequestSubmitted(
        uint256 indexed requestId,
        address indexed applicant,
        bytes32 indexed resourceId,
        uint64 durationSeconds,
        uint64 deadline
    );
    event RecommendationAttached(
        uint256 indexed requestId,
        Recommendation recommendation,
        uint16 confidenceScore,
        bytes32 modelVersion,
        bytes32 inputDataHash
    );
    event RequestApproved(uint256 indexed requestId, address indexed approver);
    event RequestRejected(uint256 indexed requestId, address indexed reviewer, bytes32 reasonHash);
    event RequestCancelled(uint256 indexed requestId, address indexed applicant);
    event RequestExpired(uint256 indexed requestId);
    event OracleReplaced(address indexed oldOracle, address indexed newOracle);
    event RequestValidityPeriodUpdated(uint64 oldPeriod, uint64 newPeriod);
    event ModelVersionRegistered(bytes32 indexed modelVersion, bytes32 modelType, uint64 registeredAt);

    error ZeroAddress();
    error InvalidResourceId();
    error ResourceHasNoOwner();
    error InvalidDuration();
    error ApplicantIsRestricted();
    error RequestNotFound();
    error InvalidStateTransition(RequestStatus current, RequestStatus expected);
    error RequestDeadlinePassed();
    error RequestNotYetExpired();
    error NotResourceOwner();
    error NotApplicant();
    error InvalidRecommendation();
    error InvalidConfidenceScore();
    error InvalidModelMetadata();
    error ModelVersionNotRegistered(bytes32 modelVersion);
    error ModelVersionAlreadyRegistered(bytes32 modelVersion);
    error InvalidReasonHash();
    error SameOracleAddress();
    error InvalidValidityPeriod();

    /// @notice Initializes the request manager with admin, oracle, and access control manager addresses.
    /// @param admin Address granted DEFAULT_ADMIN_ROLE.
    /// @param oracle Address granted ORACLE_ROLE.
    /// @param accessControlManagerAddress Address of the AccessControlManager contract.
    constructor(address admin, address oracle, address accessControlManagerAddress) {
        if (admin == address(0) || oracle == address(0) || accessControlManagerAddress == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, oracle);
        currentOracle = oracle;
        accessControlManager = IAccessControlManager(accessControlManagerAddress);
        requestValidityPeriod = 7 days;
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

    /// @notice Submits a new time-limited access request in PENDING state.
    /// @param resourceId Identifier of the requested resource.
    /// @param durationSeconds Requested duration of access in seconds.
    /// @return requestId Identifier of the newly created request.
    function submitRequest(
        bytes32 resourceId,
        uint64 durationSeconds
    ) external whenNotPaused returns (uint256 requestId) {
        if (resourceId == bytes32(0)) revert InvalidResourceId();
        if (durationSeconds == 0 || durationSeconds > MAX_ACCESS_DURATION) revert InvalidDuration();
        if (accessControlManager.getResourceOwner(resourceId) == address(0)) revert ResourceHasNoOwner();
        if (accessControlManager.isRestricted(msg.sender)) revert ApplicantIsRestricted();

        unchecked {
            requestId = ++_requestCounter;
        }

        uint64 nowTs = uint64(block.timestamp);
        uint64 deadline = nowTs + requestValidityPeriod;

        _requests[requestId] = Request({
            applicant: msg.sender,
            durationSeconds: durationSeconds,
            status: RequestStatus.PENDING,
            recommendation: Recommendation.NONE,
            confidenceScore: 0,
            createdAt: nowTs,
            deadline: deadline,
            resourceId: resourceId,
            modelVersion: bytes32(0),
            inputDataHash: bytes32(0),
            reasonHash: bytes32(0)
        });

        emit RequestSubmitted(requestId, msg.sender, resourceId, durationSeconds, deadline);
    }

    /// @notice Attaches an ML oracle recommendation, transitioning a request from PENDING to RECOMMENDED.
    /// @param requestId Identifier of the request.
    /// @param recommendation Model verdict (APPROVE or REJECT).
    /// @param confidenceScore Model confidence in basis points (0..10000).
    /// @param modelVersion Encoded version identifier of the ML model.
    /// @param inputDataHash Keccak256 hash of off-chain model input features.
    function attachRecommendation(
        uint256 requestId,
        Recommendation recommendation,
        uint16 confidenceScore,
        bytes32 modelVersion,
        bytes32 inputDataHash
    ) external onlyRole(ORACLE_ROLE) whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        if (req.status != RequestStatus.PENDING) {
            revert InvalidStateTransition(req.status, RequestStatus.PENDING);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (recommendation == Recommendation.NONE) revert InvalidRecommendation();
        if (confidenceScore > MAX_CONFIDENCE_SCORE) revert InvalidConfidenceScore();
        if (modelVersion == bytes32(0) || inputDataHash == bytes32(0)) revert InvalidModelMetadata();
        if (!_registeredModels[modelVersion].active) revert ModelVersionNotRegistered(modelVersion);

        req.status = RequestStatus.RECOMMENDED;
        req.recommendation = recommendation;
        req.confidenceScore = confidenceScore;
        req.modelVersion = modelVersion;
        req.inputDataHash = inputDataHash;

        emit RecommendationAttached(requestId, recommendation, confidenceScore, modelVersion, inputDataHash);
    }

    /// @notice Approves a RECOMMENDED request and grants access via AccessControlManager.
    /// @param requestId Identifier of the request.
    function approveRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        if (req.status != RequestStatus.RECOMMENDED) {
            revert InvalidStateTransition(req.status, RequestStatus.RECOMMENDED);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (accessControlManager.getResourceOwner(req.resourceId) != msg.sender) revert NotResourceOwner();
        if (accessControlManager.isRestricted(req.applicant)) revert ApplicantIsRestricted();

        req.status = RequestStatus.APPROVED;

        emit RequestApproved(requestId, msg.sender);
        accessControlManager.grantAccess(req.applicant, req.resourceId, req.durationSeconds);
    }

    /// @notice Rejects a PENDING or RECOMMENDED request with an off-chain reason hash.
    /// @param requestId Identifier of the request.
    /// @param reasonHash Keccak256 hash of the rejection reason.
    function rejectRequest(uint256 requestId, bytes32 reasonHash) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        if (req.status != RequestStatus.PENDING && req.status != RequestStatus.RECOMMENDED) {
            revert InvalidStateTransition(req.status, RequestStatus.RECOMMENDED);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (accessControlManager.getResourceOwner(req.resourceId) != msg.sender) revert NotResourceOwner();
        if (reasonHash == bytes32(0)) revert InvalidReasonHash();

        req.status = RequestStatus.REJECTED;
        req.reasonHash = reasonHash;

        emit RequestRejected(requestId, msg.sender, reasonHash);
    }

    /// @notice Cancels a PENDING request by its original applicant.
    /// @param requestId Identifier of the request.
    function cancelRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        if (req.applicant != msg.sender) revert NotApplicant();
        if (req.status != RequestStatus.PENDING) {
            revert InvalidStateTransition(req.status, RequestStatus.PENDING);
        }

        req.status = RequestStatus.CANCELLED;

        emit RequestCancelled(requestId, msg.sender);
    }

    /// @notice Marks an overdue PENDING or RECOMMENDED request as EXPIRED.
    /// @param requestId Identifier of the request.
    function expireRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        if (req.status != RequestStatus.PENDING && req.status != RequestStatus.RECOMMENDED) {
            revert InvalidStateTransition(req.status, RequestStatus.PENDING);
        }
        if (block.timestamp <= req.deadline) revert RequestNotYetExpired();

        req.status = RequestStatus.EXPIRED;

        emit RequestExpired(requestId);
    }

    /// @notice Atomically replaces the active oracle address.
    /// @param newOracle New address to receive ORACLE_ROLE.
    function replaceOracle(address newOracle) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newOracle == address(0)) revert ZeroAddress();
        if (newOracle == currentOracle) revert SameOracleAddress();

        address oldOracle = currentOracle;
        _revokeRole(ORACLE_ROLE, oldOracle);
        _grantRole(ORACLE_ROLE, newOracle);
        currentOracle = newOracle;

        emit OracleReplaced(oldOracle, newOracle);
    }

    /// @notice Updates the default validity period for newly submitted requests.
    /// @param newPeriod New validity period in seconds.
    function setRequestValidityPeriod(uint64 newPeriod) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newPeriod < MIN_VALIDITY_PERIOD || newPeriod > MAX_VALIDITY_PERIOD) {
            revert InvalidValidityPeriod();
        }
        uint64 oldPeriod = requestValidityPeriod;
        requestValidityPeriod = newPeriod;

        emit RequestValidityPeriodUpdated(oldPeriod, newPeriod);
    }

    /// @notice Pauses request processing in case of emergency.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Resumes paused request processing.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Returns full details of a request by identifier.
    /// @param requestId Identifier of the request.
    /// @return Stored Request struct.
    function getRequest(uint256 requestId) external view returns (Request memory) {
        Request memory req = _requests[requestId];
        if (req.status == RequestStatus.NONE) revert RequestNotFound();
        return req;
    }

    /// @notice Returns the total number of submitted requests.
    /// @return Current request counter value.
    function requestCount() external view returns (uint256) {
        return _requestCounter;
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
