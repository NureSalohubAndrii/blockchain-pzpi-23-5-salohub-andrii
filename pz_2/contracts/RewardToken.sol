// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "./interfaces/IRewardToken.sol";

/**
 * @title RewardToken (CRT)
 * @author Салогуб А. С. (ПЗПІ-23-5)
 * @notice Токен лояльності CrowdRewardToken (CRT) стандарту ERC-20 для вкладників.
 * @dev Карбування токенів дозволено лише контракту платформи краудфандингу.
 */
contract RewardToken is ERC20, Ownable, IRewardToken {
    address public platform;

    modifier onlyPlatform() {
        if (msg.sender != platform) revert UnauthorizedMinter();
        _;
    }

    /**
     * @notice Конструктор ініціалізує назву токена, символ та власника
     * @param initialOwner Адреса первинного адміністратора
     */
    constructor(address initialOwner)
        ERC20("CrowdRewardToken", "CRT")
        Ownable(initialOwner)
    {}

    /**
     * @notice Встановлення або оновлення адреси контракту платформи
     * @param newPlatform Адреса розгорнутого контракту CrowdfundingPlatform
     */
    function setPlatform(address newPlatform) external override onlyOwner {
        if (newPlatform == address(0)) revert InvalidAddress();
        address previous = platform;
        platform = newPlatform;
        emit PlatformUpdated(previous, newPlatform);
    }

    /**
     * @notice Карбування нагородних токенів для благодійника
     * @param backer Адреса вкладника, який отримує нагороду
     * @param amount Кількість токенів у мінімальних одиницях (18 decimals)
     */
    function mintReward(address backer, uint256 amount) external override onlyPlatform {
        if (backer == address(0)) revert InvalidAddress();
        _mint(backer, amount);
        emit RewardMinted(backer, amount);
    }
}
