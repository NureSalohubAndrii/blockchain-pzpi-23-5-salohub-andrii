// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IAccessControlManager} from "../interfaces/IAccessControlManager.sol";

/// @title Unoptimized baseline for gas comparison
/// @notice Same logic as AccessRequestManager, but without struct packing, bytes32 version and immutable reference.
contract AccessRequestManagerUnoptimized is AccessControl, Pausable {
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
        uint256 durationSeconds;
        uint256 status;
        uint256 recommendation;
        uint256 confidenceScore;
        uint256 createdAt;
        uint256 deadline;
        bytes32 resourceId;
        string modelVersion;
        bytes32 inputDataHash;
        bytes32 reasonHash;
    }

    IAccessControlManager public accessControlManager;
    address public currentOracle;
    uint256 public requestValidityPeriod;

    uint256 private _requestCounter;
    mapping(uint256 => Request) private _requests;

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
        string modelVersion,
        bytes32 inputDataHash
    );
    event RequestApproved(uint256 indexed requestId, address indexed approver);
    event RequestRejected(uint256 indexed requestId, address indexed reviewer, bytes32 reasonHash);
    event RequestCancelled(uint256 indexed requestId, address indexed applicant);
    event RequestExpired(uint256 indexed requestId);
    event OracleReplaced(address indexed oldOracle, address indexed newOracle);
    event RequestValidityPeriodUpdated(uint64 oldPeriod, uint64 newPeriod);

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

        requestId = ++_requestCounter;

        uint256 nowTs = block.timestamp;
        uint256 deadline = nowTs + requestValidityPeriod;

        _requests[requestId] = Request({
            applicant: msg.sender,
            durationSeconds: durationSeconds,
            status: uint256(RequestStatus.PENDING),
            recommendation: uint256(Recommendation.NONE),
            confidenceScore: 0,
            createdAt: nowTs,
            deadline: deadline,
            resourceId: resourceId,
            modelVersion: "",
            inputDataHash: bytes32(0),
            reasonHash: bytes32(0)
        });

        emit RequestSubmitted(requestId, msg.sender, resourceId, durationSeconds, uint64(deadline));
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
        string calldata modelVersion,
        bytes32 inputDataHash
    ) external onlyRole(ORACLE_ROLE) whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        if (req.status != uint256(RequestStatus.PENDING)) {
            revert InvalidStateTransition(RequestStatus(req.status), RequestStatus.PENDING);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (recommendation == Recommendation.NONE) revert InvalidRecommendation();
        if (confidenceScore > MAX_CONFIDENCE_SCORE) revert InvalidConfidenceScore();
        if (bytes(modelVersion).length == 0 || inputDataHash == bytes32(0)) revert InvalidModelMetadata();

        req.status = uint256(RequestStatus.RECOMMENDED);
        req.recommendation = uint256(recommendation);
        req.confidenceScore = confidenceScore;
        req.modelVersion = modelVersion;
        req.inputDataHash = inputDataHash;

        emit RecommendationAttached(requestId, recommendation, confidenceScore, modelVersion, inputDataHash);
    }

    /// @notice Approves a RECOMMENDED request and grants access via AccessControlManager.
    /// @param requestId Identifier of the request.
    function approveRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        if (req.status != uint256(RequestStatus.RECOMMENDED)) {
            revert InvalidStateTransition(RequestStatus(req.status), RequestStatus.RECOMMENDED);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (accessControlManager.getResourceOwner(req.resourceId) != msg.sender) revert NotResourceOwner();
        if (accessControlManager.isRestricted(req.applicant)) revert ApplicantIsRestricted();

        req.status = uint256(RequestStatus.APPROVED);

        emit RequestApproved(requestId, msg.sender);
        accessControlManager.grantAccess(req.applicant, req.resourceId, uint64(req.durationSeconds));
    }

    /// @notice Rejects a PENDING or RECOMMENDED request with an off-chain reason hash.
    /// @param requestId Identifier of the request.
    /// @param reasonHash Keccak256 hash of the rejection reason.
    function rejectRequest(uint256 requestId, bytes32 reasonHash) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        if (req.status != uint256(RequestStatus.PENDING) && req.status != uint256(RequestStatus.RECOMMENDED)) {
            revert InvalidStateTransition(RequestStatus(req.status), RequestStatus.RECOMMENDED);
        }
        if (block.timestamp > req.deadline) revert RequestDeadlinePassed();
        if (accessControlManager.getResourceOwner(req.resourceId) != msg.sender) revert NotResourceOwner();
        if (reasonHash == bytes32(0)) revert InvalidReasonHash();

        req.status = uint256(RequestStatus.REJECTED);
        req.reasonHash = reasonHash;

        emit RequestRejected(requestId, msg.sender, reasonHash);
    }

    /// @notice Cancels a PENDING request by its original applicant.
    /// @param requestId Identifier of the request.
    function cancelRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        if (req.applicant != msg.sender) revert NotApplicant();
        if (req.status != uint256(RequestStatus.PENDING)) {
            revert InvalidStateTransition(RequestStatus(req.status), RequestStatus.PENDING);
        }

        req.status = uint256(RequestStatus.CANCELLED);

        emit RequestCancelled(requestId, msg.sender);
    }

    /// @notice Marks an overdue PENDING or RECOMMENDED request as EXPIRED.
    /// @param requestId Identifier of the request.
    function expireRequest(uint256 requestId) external whenNotPaused {
        Request storage req = _requests[requestId];
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        if (req.status != uint256(RequestStatus.PENDING) && req.status != uint256(RequestStatus.RECOMMENDED)) {
            revert InvalidStateTransition(RequestStatus(req.status), RequestStatus.PENDING);
        }
        if (block.timestamp <= req.deadline) revert RequestNotYetExpired();

        req.status = uint256(RequestStatus.EXPIRED);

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
        uint256 oldPeriod = requestValidityPeriod;
        requestValidityPeriod = newPeriod;

        emit RequestValidityPeriodUpdated(uint64(oldPeriod), newPeriod);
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
        if (req.status == uint256(RequestStatus.NONE)) revert RequestNotFound();
        return req;
    }

    /// @notice Returns the total number of submitted requests.
    /// @return Current request counter value.
    function requestCount() external view returns (uint256) {
        return _requestCounter;
    }
}
