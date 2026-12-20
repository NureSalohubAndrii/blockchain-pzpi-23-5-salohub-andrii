// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "./interfaces/ICreatorRegistry.sol";

/**
 * @title CreatorRegistry
 * @author Салогуб А. С. (ПЗПІ-23-5)
 * @notice Реєстр авторів кампаній із підтримкою рольового доступу (RBAC).
 * @dev Використовує бібліотеку OpenZeppelin AccessControl.
 */
contract CreatorRegistry is AccessControl, ICreatorRegistry {
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    bytes32 public constant CREATOR_ROLE = keccak256("CREATOR_ROLE");

    mapping(address => CreatorProfile) private _creators;

    /**
     * @notice Ініціалізує адміністратора та верифікатора під час розгортання
     * @param admin Адреса головного адміністратора системи
     */
    constructor(address admin) {
        if (admin == address(0)) revert InvalidCreatorAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(VERIFIER_ROLE, admin);
    }

    /**
     * @notice Подання заявки на реєстрацію автора кампанії
     * @param metadataURI Посилання на профіль/документи автора в IPFS або веб
     */
    function registerCreator(string calldata metadataURI) external override {
        if (_creators[msg.sender].isRegistered) {
            revert CreatorAlreadyRegistered();
        }

        _creators[msg.sender] = CreatorProfile({
            isRegistered: true,
            isVerified: false,
            registeredAt: uint32(block.timestamp),
            metadataURI: metadataURI
        });

        emit CreatorRegistered(msg.sender, metadataURI);
    }

    /**
     * @notice Надання статусу верифікованого автора
     * @dev Може викликатися лише обліковим записом з роллю VERIFIER_ROLE
     * @param creator Адреса автора для верифікації
     */
    function verifyCreator(address creator) external override onlyRole(VERIFIER_ROLE) {
        if (creator == address(0)) revert InvalidCreatorAddress();
        if (!_creators[creator].isRegistered) revert CreatorNotRegistered();

        _creators[creator].isVerified = true;
        _grantRole(CREATOR_ROLE, creator);

        emit CreatorVerified(creator, msg.sender);
    }

    /**
     * @notice Тимчасове блокування або скасування статусу автора
     * @dev Може викликатися лише адміністратором DEFAULT_ADMIN_ROLE
     * @param creator Адреса автора для блокування
     */
    function suspendCreator(address creator) external override onlyRole(DEFAULT_ADMIN_ROLE) {
        if (creator == address(0)) revert InvalidCreatorAddress();
        if (!_creators[creator].isRegistered) revert CreatorNotRegistered();

        _creators[creator].isVerified = false;
        _revokeRole(CREATOR_ROLE, creator);

        emit CreatorSuspended(creator, msg.sender);
    }

    /**
     * @notice Перевірка, чи має автор підтверджений статус у системі
     * @param creator Адреса для перевірки
     * @return bool Результат перевірки статусу
     */
    function isCreatorVerified(address creator) external view override returns (bool) {
        return _creators[creator].isVerified && hasRole(CREATOR_ROLE, creator);
    }

    /**
     * @notice Отримання повного профілю автора за його адресою
     * @param creator Адреса автора
     * @return CreatorProfile Структура з даними профілю
     */
    function getCreatorProfile(address creator) external view override returns (CreatorProfile memory) {
        return _creators[creator];
    }
}
