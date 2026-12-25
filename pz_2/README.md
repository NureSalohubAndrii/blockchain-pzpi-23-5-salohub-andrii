# Практичне заняття № 2: Смарт-контракти та децентралізований застосунок (dApp)

Децентралізована краудфандингова платформа (**Сценарій A — Краудфандинг із поверненням коштів**) на блокчейні Ethereum із токеном винагород ERC-20 (`CrowdRewardToken`, `CRT`), реєстром верифікованих авторів (`CreatorRegistry`), захистом від атак Reentrancy (патерн CEI + `ReentrancyGuard`), виплатами Pull over Push, аварійною зупинкою (`Pausable`), ціновим оракулом Chainlink ETH/USD та вебінтерфейсом на React + Vite + TypeScript.

## Технологічний стек
- **Смарт-контракти:** Solidity `0.8.24`, OpenZeppelin Contracts v5 (`AccessControl`, `ERC20`, `Ownable`, `Pausable`, `ReentrancyGuard`).
- **Інфраструктура:** Hardhat, TypeScript, TypeChain, Ethers.js v6.
- **Безпека та аналіз:** Slither, `hardhat-gas-reporter`, `solidity-coverage` (100% Lines, 96.15% Branches).
- **Тестування:** 40 автоматичних тестів (включно з атакою Reentrancy, оракулом Chainlink і керуванням часом).
- **Фронтенд:** React 18, Vite, TypeScript, Ethers.js v6, MetaMask.
- **Додаткові завдання:** Chainlink ETH/USD Price Feed + GitHub Actions CI/CD (`.github/workflows/ci.yml`).

## Структура проєкту
- `contracts/CreatorRegistry.sol` — реєстр авторів із ролями `DEFAULT_ADMIN_ROLE`, `VERIFIER_ROLE`, `CREATOR_ROLE`.
- `contracts/RewardToken.sol` — ERC-20 токен винагород `CRT` (1 ETH = 100 CRT).
- `contracts/CrowdfundingPlatform.sol` — головний контракт краудфандингу, пагінація, `Pausable`, `ReentrancyGuard`, Chainlink.
- `contracts/attacks/Attacker.sol` — контракт-атакувальник для демонстрації Reentrancy.
- `contracts/mocks/MockV3Aggregator.sol` — мок оракула Chainlink для локальної мережі та тестів.
- `scripts/deploy.ts` — скрипт розгортання для `localhost` і `sepolia` (оновлює `frontend/src/contracts/deployedContracts.json`).
- `test/` — 40 автоматичних тестів.
- `frontend/` — вебінтерфейс dApp.
- `diagrams/` — діаграми у форматах `.drawio` і `.png`: прецеденти, взаємодія контрактів, стани кампанії, атака на вразливу та захищену функції.
- `benchmark/`, `hardhat.benchmark.config.ts` — порівняння витрат газу до і після оптимізації.

## Швидкий старт

### 1. Встановлення залежностей
```bash
npm install
cd frontend && npm install && cd ..
```

### 2. Налаштування змінних середовища
Скопіюйте `.env.example` у `.env` і заповніть ключі (файл `.env` додано до `.gitignore` і не потрапляє в репозиторій):
```bash
cp .env.example .env
```

### 3. Компіляція, тести, газ, покриття та Slither
```bash
npm run compile
npm run gas-report
npm run coverage
npm run slither
```

### 4. Локальний запуск і тестування dApp
1. Запустіть локальний вузол Hardhat (термінал 1):
   ```bash
   npm run node
   ```
2. Розгорніть контракти локально (термінал 2):
   ```bash
   npm run deploy:local
   ```
3. Запустіть фронтенд (термінал 3):
   ```bash
   cd frontend && npm run dev
   ```
4. Підключіть MetaMask до `http://127.0.0.1:8545` (Chain ID `31337`), імпортуйте 2 акаунти з виводу `hardhat node` і пройдіть повний сценарій.

### 5. Розгортання та верифікація у мережі Sepolia
```bash
npm run deploy:sepolia

npx hardhat verify --network sepolia <CREATOR_REGISTRY_ADDRESS> <DEPLOYER_ADDRESS>
npx hardhat verify --network sepolia <REWARD_TOKEN_ADDRESS> <DEPLOYER_ADDRESS>
npx hardhat verify --network sepolia <PLATFORM_ADDRESS> <CREATOR_REGISTRY_ADDRESS> <REWARD_TOKEN_ADDRESS> 0x694AA1769357215DE4FAC081bf1f309aDC325306
```
