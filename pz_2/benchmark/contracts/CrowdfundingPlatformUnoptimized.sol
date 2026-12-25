// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../../contracts/interfaces/ICreatorRegistry.sol";
import "../../contracts/interfaces/IRewardToken.sol";
import {AggregatorV3Interface} from "../../contracts/CrowdfundingPlatform.sol";

/**
 * @title CrowdfundingPlatformUnoptimized
 * @author Салогуб А. С. (ПЗПІ-23-5)
 * @notice Варіант без оптимізацій: поля Campaign не упаковано, рядкові require, title у memory.
 * @dev Лише для порівняння витрат газу, у мережу не розгортається.
 */
contract CrowdfundingPlatformUnoptimized is Ownable, Pausable, ReentrancyGuard {
    enum CampaignState {
        Active,
        Successful,
        Failed,
        Claimed
    }

    struct Campaign {
        address creator;
        uint256 deadline;
        CampaignState state;
        uint256 goalAmount;
        uint256 raisedAmount;
        bool fundsClaimed;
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

    uint256 public constant REWARD_RATE = 100;

    ICreatorRegistry public immutable creatorRegistry;
    IRewardToken public immutable rewardToken;
    AggregatorV3Interface public immutable priceFeed;

    mapping(uint256 => Campaign) private _campaigns;
    mapping(uint256 => mapping(address => uint256)) private _contributions;
    uint256 public campaignCount;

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
        require(registryAddress != address(0) && tokenAddress != address(0), "Invalid contract address");
        creatorRegistry = ICreatorRegistry(registryAddress);
        rewardToken = IRewardToken(tokenAddress);
        priceFeed = AggregatorV3Interface(priceFeedAddress);
    }

    /**
     * @notice Створення нової краудфандингової кампанії
     * @dev Доступно лише верифікованим авторам (CREATOR_ROLE у CreatorRegistry)
     * @param title Назва кампанії
     * @param goalAmount Цільова сума збору у Wei (мусить бути > 0)
     * @param durationInSeconds Тривалість збору в секундах (мусить бути > 0)
     * @return id Ідентифікатор створеної кампанії
     */
    function createCampaign(
        string memory title,
        uint256 goalAmount,
        uint32 durationInSeconds
    ) external whenNotPaused returns (uint256 id) {
        require(creatorRegistry.isCreatorVerified(msg.sender), "Caller is not a verified creator");
        require(goalAmount != 0, "Campaign goal must be greater than zero");
        require(durationInSeconds != 0, "Campaign duration must be greater than zero");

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
    function contribute(uint256 campaignId) external payable whenNotPaused nonReentrant {
        require(msg.value != 0, "Contribution must be greater than zero");

        Campaign storage campaign = _campaigns[campaignId];
        require(campaign.creator != address(0), "Campaign not found");
        require(block.timestamp <= campaign.deadline, "Campaign has already ended");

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
    function claimFunds(uint256 campaignId) external nonReentrant whenNotPaused {
        Campaign storage campaign = _campaigns[campaignId];
        require(campaign.creator != address(0), "Campaign not found");
        require(msg.sender == campaign.creator, "Caller is not a verified creator");
        require(block.timestamp > campaign.deadline, "Campaign is still active");
        require(campaign.raisedAmount >= campaign.goalAmount, "Campaign goal was not reached");
        require(!campaign.fundsClaimed, "Funds have already been claimed");

        campaign.state = CampaignState.Claimed;
        campaign.fundsClaimed = true;
        uint256 amountToTransfer = campaign.raisedAmount;

        (bool success, ) = campaign.creator.call{value: amountToTransfer}("");
        require(success, "ETH transfer failed");

        emit FundsClaimed(campaignId, campaign.creator, amountToTransfer);
    }

    /**
     * @notice Самостійне повернення внеску вкладником у разі провалу кампанії
     * @dev Захищено патерном Checks-Effects-Interactions та м'ютексом nonReentrant
     * @param campaignId Ідентифікатор кампанії
     */
    function claimRefund(uint256 campaignId) external nonReentrant whenNotPaused {
        Campaign storage campaign = _campaigns[campaignId];
        require(campaign.creator != address(0), "Campaign not found");
        require(block.timestamp > campaign.deadline, "Campaign is still active");
        require(campaign.raisedAmount < campaign.goalAmount, "Campaign goal was already met");

        uint256 userContribution = _contributions[campaignId][msg.sender];
        require(userContribution != 0, "No contribution to refund");

        if (campaign.state == CampaignState.Active) {
            campaign.state = CampaignState.Failed;
        }

        _contributions[campaignId][msg.sender] = 0;

        (bool success, ) = msg.sender.call{value: userContribution}("");
        require(success, "ETH transfer failed");

        emit RefundClaimed(campaignId, msg.sender, userContribution);
    }

    /**
     * @notice НАВМИСНО ВРАЗЛИВА версія виведення внеску для демонстрації атаки Reentrancy (Крок 4)
     * @dev УВАГА: Порушено патерн CEI та відсутній м'ютекс nonReentrant!
     * @param campaignId Ідентифікатор кампанії
     */
    function vulnerableRefund(uint256 campaignId) external {
        Campaign storage campaign = _campaigns[campaignId];
        require(campaign.creator != address(0), "Campaign not found");
        require(block.timestamp > campaign.deadline, "Campaign is still active");
        require(campaign.raisedAmount < campaign.goalAmount, "Campaign goal was already met");

        uint256 amount = _contributions[campaignId][msg.sender];
        require(amount != 0, "No contribution to refund");

        (bool success, ) = msg.sender.call{value: amount}("");
        require(success, "ETH transfer failed");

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
                uint32(c.deadline),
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
        require(c.creator != address(0), "Campaign not found");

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
