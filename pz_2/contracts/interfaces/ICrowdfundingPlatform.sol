// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title ICrowdfundingPlatform
 * @notice Інтерфейс головного контракту платформи краудфандингу
 */
interface ICrowdfundingPlatform {
    enum CampaignState {
        Active,
        Successful,
        Failed,
        Claimed
    }

    struct Campaign {
        address creator;
        uint32 deadline;
        CampaignState state;
        bool fundsClaimed;
        uint256 goalAmount;
        uint256 raisedAmount;
        string title;
    }

    struct CampaignResponse {
        uint256 id;
        address creator;
        uint32 deadline;
        uint8 state;
        bool fundsClaimed;
        uint256 goalAmount;
        uint256 raisedAmount;
        string title;
    }

    event CampaignCreated(uint256 indexed campaignId, address indexed creator, uint256 goalAmount, uint32 deadline, string title);
    event ContributionMade(uint256 indexed campaignId, address indexed backer, uint256 amount, uint256 rewardMinted);
    event FundsClaimed(uint256 indexed campaignId, address indexed creator, uint256 amount);
    event RefundClaimed(uint256 indexed campaignId, address indexed backer, uint256 amount);

    error NotVerifiedCreator();
    error InvalidAddress();
    error InvalidCampaignGoal();
    error InvalidDuration();
    error CampaignNotFound();
    error CampaignNotActive();
    error CampaignAlreadyEnded();
    error CampaignStillActive();
    error GoalNotReached();
    error GoalAlreadyMet();
    error NoContributionToRefund();
    error FundsAlreadyClaimed();
    error ZeroContribution();
    error TransferFailed();
    error PaginationOutOfBounds();

    function campaignCount() external view returns (uint256);
    function createCampaign(string calldata title, uint256 goalAmount, uint32 durationInSeconds) external returns (uint256 campaignId);
    function contribute(uint256 campaignId) external payable;
    function claimFunds(uint256 campaignId) external;
    function claimRefund(uint256 campaignId) external;
    function getCampaigns(uint256 offset, uint256 limit) external view returns (CampaignResponse[] memory);
    function getContribution(uint256 campaignId, address backer) external view returns (uint256);
}
