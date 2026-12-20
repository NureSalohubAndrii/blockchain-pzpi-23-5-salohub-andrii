// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IAccessControlManager} from "../interfaces/IAccessControlManager.sol";

contract AccessRequestManagerUnoptimized is AccessControl {
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");

    struct UnoptimizedRequest {
        uint256 id;
        address applicant;
        bytes32 resourceId;
        uint256 durationSeconds;
        uint256 status;
        uint256 recommendation;
        uint256 confidenceScore;
        uint256 createdAt;
        uint256 deadline;
        string modelVersion;
        bytes32 inputDataHash;
    }

    IAccessControlManager public accessControlManager;
    uint256 public requestValidityPeriod;
    uint256 private _requestCounter;
    mapping(uint256 => UnoptimizedRequest) private _requests;

    /// @notice Initializes the unoptimized baseline contract.
    /// @param admin Address granted DEFAULT_ADMIN_ROLE.
    /// @param oracle Address granted ORACLE_ROLE.
    /// @param accessControlManagerAddress Address of AccessControlManager.
    constructor(address admin, address oracle, address accessControlManagerAddress) {
        require(admin != address(0), "Admin cannot be zero address");
        require(oracle != address(0), "Oracle cannot be zero address");
        require(accessControlManagerAddress != address(0), "ACM cannot be zero address");
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, oracle);
        accessControlManager = IAccessControlManager(accessControlManagerAddress);
        requestValidityPeriod = 7 days;
    }

    /// @notice Submits a request using unpacked uint256 storage slots.
    /// @param resourceId Identifier of the requested resource.
    /// @param durationSeconds Requested duration in seconds.
    /// @return requestId Newly created request identifier.
    function submitRequest(bytes32 resourceId, uint256 durationSeconds) external returns (uint256 requestId) {
        require(resourceId != bytes32(0), "Invalid resource identifier provided");
        require(durationSeconds > 0 && durationSeconds <= 30 days, "Duration must be between 1 second and 30 days");
        require(accessControlManager.getResourceOwner(resourceId) != address(0), "Resource has no registered owner");
        require(!accessControlManager.isRestricted(msg.sender), "Applicant is currently restricted");

        _requestCounter = _requestCounter + 1;
        requestId = _requestCounter;

        _requests[requestId] = UnoptimizedRequest({
            id: requestId,
            applicant: msg.sender,
            resourceId: resourceId,
            durationSeconds: durationSeconds,
            status: 1,
            recommendation: 0,
            confidenceScore: 0,
            createdAt: block.timestamp,
            deadline: block.timestamp + requestValidityPeriod,
            modelVersion: "",
            inputDataHash: bytes32(0)
        });
    }

    /// @notice Attaches a recommendation storing modelVersion as dynamic string.
    /// @param requestId Identifier of the request.
    /// @param recommendation Model verdict.
    /// @param confidenceScore Model confidence score.
    /// @param modelVersion Dynamic string version of the ML model.
    /// @param inputDataHash Hash of off-chain model input features.
    function attachRecommendation(
        uint256 requestId,
        uint256 recommendation,
        uint256 confidenceScore,
        string memory modelVersion,
        bytes32 inputDataHash
    ) external onlyRole(ORACLE_ROLE) {
        UnoptimizedRequest storage req = _requests[requestId];
        require(req.status == 1, "Request must be in PENDING state");
        require(block.timestamp <= req.deadline, "Request deadline has passed");
        require(recommendation == 1 || recommendation == 2, "Invalid recommendation value");
        require(confidenceScore <= 10000, "Confidence score exceeds maximum");
        require(bytes(modelVersion).length > 0 && inputDataHash != bytes32(0), "Invalid model metadata");

        req.status = 2;
        req.recommendation = recommendation;
        req.confidenceScore = confidenceScore;
        req.modelVersion = modelVersion;
        req.inputDataHash = inputDataHash;
    }

    /// @notice Approves a request reading non-immutable contract storage reference.
    /// @param requestId Identifier of the request.
    function approveRequest(uint256 requestId) external {
        UnoptimizedRequest storage req = _requests[requestId];
        require(req.status == 2, "Request must be in RECOMMENDED state");
        require(block.timestamp <= req.deadline, "Request deadline has passed");
        require(accessControlManager.getResourceOwner(req.resourceId) == msg.sender, "Caller is not resource owner");
        require(!accessControlManager.isRestricted(req.applicant), "Applicant is currently restricted");

        req.status = 3;
        accessControlManager.grantAccess(req.applicant, req.resourceId, uint64(req.durationSeconds));
    }
}
