// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title IRewardToken
 * @notice Інтерфейс токена винагороди стандарту ERC-20 для вкладників
 */
interface IRewardToken is IERC20 {
    event RewardMinted(address indexed backer, uint256 amount);
    event PlatformUpdated(address indexed previousPlatform, address indexed newPlatform);

    error UnauthorizedMinter();
    error InvalidAddress();

    function mintReward(address backer, uint256 amount) external;
    function setPlatform(address newPlatform) external;
}
