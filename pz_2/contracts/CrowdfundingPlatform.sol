// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./interfaces/ICreatorRegistry.sol";
import "./interfaces/IRewardToken.sol";
import "./interfaces/ICrowdfundingPlatform.sol";

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        );
}

/**
 * @title CrowdfundingPlatform
 * @author Салогуб А. С. (ПЗПІ-23-5)
 * @notice Головний контракт децентралізованого краудфандингу з поверненням коштів.
 * @dev Реалізує патерни Pull over Push, Checks-Effects-Interactions, Pausable, ReentrancyGuard та інтеграцію Chainlink.
 */
contract CrowdfundingPlatform is Ownable, Pausable, ReentrancyGuard, ICrowdfundingPlatform {
    uint256 public constant REWARD_RATE = 100;

    ICreatorRegistry public immutable creatorRegistry;
    IRewardToken public immutable rewardToken;
    AggregatorV3Interface public immutable priceFeed;

    mapping(uint256 => Campaign) private _campaigns;
    mapping(uint256 => mapping(address => uint256)) private _contributions;
    uint256 public override campaignCount;

    /**
     * @notice Конструктор ініціалізує залежності платформи
     * @param registryAddress Адреса розгорнутого контракту CreatorRegistry
     * @param tokenAddress Адреса розгорнутого контракту RewardToken
     * @param priceFeedAddress Адреса оракула цін Chainlink ETH/USD (може бути 0 при відсутності)
     */
    constructor(
        address registryAddress,
        address tokenAddress,
        address priceFeedAddress
    ) Ownable(msg.sender) {
        if (registryAddress == address(0) || tokenAddress == address(0)) {
            revert InvalidAddress();
        }
        creatorRegistry = ICreatorRegistry(registryAddress);
        rewardToken = IRewardToken(tokenAddress);
        priceFeed = AggregatorV3Interface(priceFeedAddress);
    }

    /**
     * @notice Створення нової краудфандингової кампанії
     * @dev Доступно лише верифікованим авторам (CREATOR_ROLE у CreatorRegistry)
     * @param title Назва кампанії (передається як calldata для економії газу)
     * @param goalAmount Цільова сума збору у Wei (мусить бути > 0)
     * @param durationInSeconds Тривалість збору в секундах (мусить бути > 0)
     * @return id Ідентифікатор створеної кампанії
     */
    function createCampaign(
        string calldata title,
        uint256 goalAmount,
        uint32 durationInSeconds
    ) external override whenNotPaused returns (uint256 id) {
        if (!creatorRegistry.isCreatorVerified(msg.sender)) {
            revert NotVerifiedCreator();
        }
        if (goalAmount == 0) revert InvalidCampaignGoal();
        if (durationInSeconds == 0) revert InvalidDuration();

        id = campaignCount++;
        uint32 deadline = uint32(block.timestamp) + durationInSeconds;

        _campaigns[id] = Campaign({
            creator: msg.sender,
            deadline: deadline,
            state: CampaignState.Active,
            fundsClaimed: false,
            goalAmount: goalAmount,
            raisedAmount: 0,
            title: title
        });

        emit CampaignCreated(id, msg.sender, goalAmount, deadline, title);
    }

    /**
     * @notice Внесення благодійного внеску в ETH на користь кампанії
     * @dev Автоматично нараховує нагородні токени CRT через контракт RewardToken
     * @param campaignId Ідентифікатор кампанії
     */
    function contribute(uint256 campaignId) external payable override whenNotPaused nonReentrant {
        if (msg.value == 0) revert ZeroContribution();

        Campaign storage campaign = _campaigns[campaignId];
        if (campaign.creator == address(0)) revert CampaignNotFound();
        if (block.timestamp > campaign.deadline) revert CampaignAlreadyEnded();

        campaign.raisedAmount += msg.value;
        _contributions[campaignId][msg.sender] += msg.value;

        uint256 rewardAmount = msg.value * REWARD_RATE;
        rewardToken.mintReward(msg.sender, rewardAmount);

        emit ContributionMade(campaignId, msg.sender, msg.value, rewardAmount);
    }

    /**
     * @notice Виведення зібраних коштів автором у разі успішного завершення кампанії
     * @dev Реалізує патерн Pull over Push та Checks-Effects-Interactions (CEI)
     * @param campaignId Ідентифікатор кампанії
     */
    function claimFunds(uint256 campaignId) external override nonReentrant whenNotPaused {
        Campaign storage campaign = _campaigns[campaignId];
        if (campaign.creator == address(0)) revert CampaignNotFound();
        if (msg.sender != campaign.creator) revert NotVerifiedCreator();
        if (block.timestamp <= campaign.deadline) revert CampaignStillActive();
        if (campaign.raisedAmount < campaign.goalAmount) revert GoalNotReached();
        if (campaign.fundsClaimed) revert FundsAlreadyClaimed();

        campaign.state = CampaignState.Claimed;
        campaign.fundsClaimed = true;
        uint256 amountToTransfer = campaign.raisedAmount;

        (bool success, ) = campaign.creator.call{value: amountToTransfer}("");
        if (!success) revert TransferFailed();

        emit FundsClaimed(campaignId, campaign.creator, amountToTransfer);
    }

    /**
     * @notice Самостійне повернення внеску вкладником у разі провалу кампанії
     * @dev Захищено патерном Checks-Effects-Interactions та м'ютексом nonReentrant
     * @param campaignId Ідентифікатор кампанії
     */
    function claimRefund(uint256 campaignId) external override nonReentrant whenNotPaused {
        Campaign storage campaign = _campaigns[campaignId];
        if (campaign.creator == address(0)) revert CampaignNotFound();
        if (block.timestamp <= campaign.deadline) revert CampaignStillActive();
        if (campaign.raisedAmount >= campaign.goalAmount) revert GoalAlreadyMet();

        uint256 userContribution = _contributions[campaignId][msg.sender];
        if (userContribution == 0) revert NoContributionToRefund();

        if (campaign.state == CampaignState.Active) {
            campaign.state = CampaignState.Failed;
        }

        _contributions[campaignId][msg.sender] = 0;

        (bool success, ) = msg.sender.call{value: userContribution}("");
        if (!success) revert TransferFailed();

        emit RefundClaimed(campaignId, msg.sender, userContribution);
    }

    /**
     * @notice НАВМИСНО ВРАЗЛИВА версія виведення внеску для демонстрації атаки Reentrancy (Крок 4)
     * @dev УВАГА: Порушено патерн CEI та відсутній м'ютекс nonReentrant!
     * @param campaignId Ідентифікатор кампанії
     */
    function vulnerableRefund(uint256 campaignId) external {
        Campaign storage campaign = _campaigns[campaignId];
        if (campaign.creator == address(0)) revert CampaignNotFound();
        if (block.timestamp <= campaign.deadline) revert CampaignStillActive();
        if (campaign.raisedAmount >= campaign.goalAmount) revert GoalAlreadyMet();

        uint256 amount = _contributions[campaignId][msg.sender];
        if (amount == 0) revert NoContributionToRefund();

        (bool success, ) = msg.sender.call{value: amount}("");
        if (!success) revert TransferFailed();

        _contributions[campaignId][msg.sender] = 0;
    }

    /**
     * @notice Безпечне читання списку кампаній частинами (пагінація)
     * @param offset Початковий індекс для читання
     * @param limit Максимальна кількість записів у відповіді
     * @return result Масив об'єктів CampaignResponse
     */
    function getCampaigns(uint256 offset, uint256 limit)
        external
        view
        override
        returns (CampaignResponse[] memory result)
    {
        if (offset >= campaignCount) return new CampaignResponse[](0);
        uint256 end = offset + limit;
        if (end > campaignCount) end = campaignCount;
        uint256 size = end - offset;

        result = new CampaignResponse[](size);
        for (uint256 i = 0; i < size; i++) {
            uint256 id = offset + i;
            Campaign storage c = _campaigns[id];
            result[i] = CampaignResponse(
                id,
                c.creator,
                c.deadline,
                uint8(c.state),
                c.fundsClaimed,
                c.goalAmount,
                c.raisedAmount,
                c.title
            );
        }
    }

    /**
     * @notice Перевірка суми внеску конкретного благодійника
     * @param campaignId Ідентифікатор кампанії
     * @param backer Адреса вкладника
     * @return Внесена сума у Wei
     */
    function getContribution(uint256 campaignId, address backer)
        external
        view
        override
        returns (uint256)
    {
        return _contributions[campaignId][backer];
    }

    /**
     * @notice Отримання актуального курсу ETH / USD з оракула Chainlink
     * @return int256 Поточна ціна ETH у доларах із 8 знаками після коми
     */
    function getLatestEthPrice() public view returns (int256) {
        if (address(priceFeed) == address(0)) return 0;
        (, int256 price, , , ) = priceFeed.latestRoundData();
        return price;
    }

    /**
     * @notice Розрахунок цілі збору кампанії в еквіваленті доларів США (USD)
     * @param campaignId Ідентифікатор кампанії
     * @return Сума у доларах США із 2 знаками після коми (центи)
     */
    function getCampaignGoalInUsd(uint256 campaignId) external view returns (uint256) {
        Campaign storage c = _campaigns[campaignId];
        if (c.creator == address(0)) revert CampaignNotFound();

        int256 ethPrice = getLatestEthPrice();
        if (ethPrice <= 0) return 0;

        return (c.goalAmount * uint256(ethPrice)) / 1e24;
    }

    /**
     * @notice Аварійна зупинка критичних функцій платформи
     * @dev Доступно лише адміністратору платформи
     */
    function pause() external onlyOwner {
        _pause();
    }

    /**
     * @notice Відновлення штатної роботи платформи після усунення загрози
     * @dev Доступно лише адміністратору платформи
     */
    function unpause() external onlyOwner {
        _unpause();
    }
}
