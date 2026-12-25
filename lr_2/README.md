# Лабораторна робота № 2: Реалізація блокчейн-частини системи
## Тема 33: Адаптивне керування правами доступу (Adaptive Access Control)

**Дисципліна:** Технологія блокчейн та машинне навчання (ТБЧ), 4-й курс  
**Студент:** Салогуб Андрій Сергійович, група ПЗПІ-23-5  
**Стек:** Solidity 0.8.24 (EVM Cancun), Hardhat 2.30, OpenZeppelin Contracts 5.6, TypeScript, ethers 6, SQLite, Slither 0.11.6. Потрібен Node.js 22.13 або новіший

---

## 1. Що змінилося порівняно з ЛР 1 і чому

| Як було в проєкті (ЛР 1) | Як стало в реалізації (ЛР 2) | Чому змінено |
|---|---|---|
| `attachRecommendation` і `restrictUser` приймали один `evidenceHash`, у який входила і версія моделі | Окремі `modelVersion` та `inputDataHash`, у `restrictUser` також `anomalyScore` | Версію моделі видно прямо в контракті |
| Чотири статуси заявки без дедлайну | Дедлайн, статуси `EXPIRED` і `CANCELLED`, функції `expireRequest()` і `cancelRequest()` | Заявка не чекає рішення нескінченно |
| Власні модифікатори `onlyAdmin`, `onlyOracle` | OpenZeppelin `AccessControl` і `Pausable` | Перевірений код і готова аварійна зупинка |
| Адресу оракула не можна було змінити | `replaceOracle()` і `replaceTotpSigner()` | Заміна викраденого ключа без повторного розгортання |
| Поля `uint256` у структурах | `uint64`, `uint16`, `uint8`, `bool`, упаковані в один слот | Менші витрати газу |
| Для пакета логів зберігався лише корінь Меркла | Структура `AuditBatch` і функція `verifyAuditLeaf()` | Запис журналу можна перевірити в контракті |
| Повторний підпис відхиляється помилкою `ProofAlreadyUsed` | Спрацьовує `IncidentAlreadyResolved` | Закритий інцидент відхиляється раніше за перевірку підпису |
| PostgreSQL | SQLite (`offchain/data/offchain.db`) | Для скриптів не потрібен окремий сервер |
| Viem | ethers 6 | Входить до набору Hardhat |
| Адміністратор – мультипідпис | Звичайний гаманець | Достатньо для тестової мережі |

---

## 2. Архітектура проєкту

```
lr_2/
├── contracts/
│   ├── interfaces/IAccessControlManager.sol
│   ├── AccessControlManager.sol          # Реєстр прав із TTL, власники ресурсів, карантин
│   ├── AccessRequestManager.sol          # FSM заявок, ML-рекомендації, дедлайни
│   ├── AuditAndRestrictionOracle.sol     # Аномалії, 2FA TOTP ECDSA, Merkle-якоріння аудиту
│   └── benchmarks/AccessRequestManagerUnoptimized.sol
├── offchain/
│   ├── storage.ts                        # База SQLite, сіль, вивантаження у файл, перевірка цілісності
│   ├── merkle.ts                         # Побудова дерева Меркла та доказів
│   └── totp.ts                           # Формування ECDSA-доказів 2FA TOTP
├── scripts/
│   ├── deploy.ts                         # Розгортання та верифікація (local / Sepolia)
│   ├── seed.ts                           # Наповнення демонстраційними ресурсами й заявками
│   ├── oracle-stub.ts                    # Заглушка ML-оракула (до ЛР 3)
│   ├── scenario.ts                       # Повне проходження головного сценарію
│   ├── verify-integrity.ts               # Демонстрація цілісності (справжній vs підмінений файл)
│   ├── gas-benchmark.ts                  # Вимірювання газу, оптимізації, L1 vs L2
│   └── plot_gas.py                       # Побудова графіків газу та вартості
├── test/
│   ├── AccessControlManager.test.ts
│   ├── AccessRequestManager.test.ts
│   ├── AuditAndRestrictionOracle.test.ts
│   └── Integration.test.ts
├── diagrams/                             # Діаграми класів і станів (.drawio, .png)
├── docs/
│   ├── gas_metrics.json
│   ├── gas_by_function.png
│   ├── gas_optimization.png
│   ├── l1_vs_l2_cost.png
│   └── slither_report.txt
└── deployments/sepolia.json              # Адреси контрактів у Sepolia
```

Автоматична перевірка (компіляція, тести, покриття, Slither) описана у файлі `.github/workflows/lr2-ci.yml` в корені репозиторію.

---

## 3. Швидкий старт і команди

```bash
npm install
npm run compile
npm test
npm run coverage
npm run scenario
npm run verify:integrity
npm run gas:benchmark
python3 scripts/plot_gas.py
npm run slither
```

### Локальна мережа Hardhat
```bash
# Термінал 1:
npx hardhat node

# Термінал 2:
npm run deploy:local
npm run seed
npm run oracle:stub
npx hardhat run scripts/scenario.ts --network localhost
```

### Розгортання та верифікація в Sepolia
1. Скопіюйте `.env.example` у `.env` і заповніть `SEPOLIA_RPC_URL`, `PRIVATE_KEY`, `ORACLE_PRIVATE_KEY`, `TOTP_SIGNER_PRIVATE_KEY`, `ETHERSCAN_API_KEY`.
2. Виконайте:
```bash
npm run deploy:sepolia
npx hardhat run scripts/seed.ts --network sepolia
npx hardhat run scripts/oracle-stub.ts --network sepolia
npm run scenario:sepolia
```

### Адреси верифікованих контрактів у Sepolia (`chainId: 11155111`)
> Автоматично збережено у `deployments/sepolia.json`; вихідний код усіх трьох контрактів верифіковано на Sepolia Etherscan.
- `AccessControlManager`: [`0xcCA6e407Df678A7606E392B8B2d34e6E50F3E895`](https://sepolia.etherscan.io/address/0xcCA6e407Df678A7606E392B8B2d34e6E50F3E895#code)
- `AccessRequestManager`: [`0x15B9fEA86831d825f280DBA19459121cFdeEc4af`](https://sepolia.etherscan.io/address/0x15B9fEA86831d825f280DBA19459121cFdeEc4af#code)
- `AuditAndRestrictionOracle`: [`0xAB53d4896Bbb5f1D44a782A34e461978C7E9a2bc`](https://sepolia.etherscan.io/address/0xAB53d4896Bbb5f1D44a782A34e461978C7E9a2bc#code)

### Транзакції повного сценарію в Sepolia (`npm run scenario:sepolia`)
1. `setResourceOwner`: [`0x380bd546...eae91ed8`](https://sepolia.etherscan.io/tx/0x380bd54643ba96e637d104e030054c8b5c5be1c9bdd049c487c115b4eae91ed8)
2. `submitRequest (#1)`: [`0xafe4392e...6009e06`](https://sepolia.etherscan.io/tx/0xafe4392ea58abd839677a22f7ea0cb1ba42298898ebc1ed24f49b1e0e6009e06)
3. `attachRecommendation`: [`0xc4df3530...728ed4d`](https://sepolia.etherscan.io/tx/0xc4df353054beb45cfba87472dc411fdc3af3e83fa341068a0e6a589de728ed4d)
4. `approveRequest`: [`0x9534b0c6...57b960a`](https://sepolia.etherscan.io/tx/0x9534b0c6df798ef34abf144c8bf336ab31b0bf541b4adf8161682f8da57b960a)
5. `restrictUser (Incident #1)`: [`0x883466f8...2912e52b`](https://sepolia.etherscan.io/tx/0x883466f8354098821958b2d5ba3c6f6986f21bedf48dc83341e663eb2912e52b)
6. `unrestrictWithTOTP`: [`0xbe11f7a9...3791abba`](https://sepolia.etherscan.io/tx/0xbe11f7a9cc906d8a5eef8696c7c25920ec2b1b303d9b6122ea0246263791abba)
7. `anchorAuditBatch (Batch #1)`: [`0xef574c5d...12844f3`](https://sepolia.etherscan.io/tx/0xef574c5d497ca34435fd2827d91371986820775345d3d25d9590ae1dd12844f3)

---

## 4. Результати тестування, покриття та безпеки

- **Тести:** 44 passing (`AccessControlManager`: 11, `AccessRequestManager`: 17, `AuditAndRestrictionOracle`: 11, `Integration`: 5).
- **Покриття коду (`solidity-coverage`):**
  - Statements: **100%**
  - Branches: **99.54%**
  - Functions: **100%**
  - Lines: **100%**
- **Статичний аналіз (Slither 0.11.6):** зауважень високого рівня немає, 2 середнього (`incorrect-equality`, `unused-return`, обидва хибні) і 9 низького (`timestamp`). Повний звіт: `docs/slither_report.txt`.

> У Sepolia всі ролі належать одному гаманцю. Розподіл ролей перевірено в тестах і локальному сценарії, де кожну роль виконує окремий обліковий запис.

---

## 5. Газ, оптимізації та вартість

`AccessRequestManagerUnoptimized` має ту саму логіку, перевірки й події, що й основний контракт, але без упакування полів, з `string` замість `bytes32` та без `immutable`.

| Функція | До | Після | Економія | Економія, % |
|---|---:|---:|---:|---:|
| `submitRequest` | 204 808 | 132 258 | 72 550 | 35,4 |
| `attachRecommendation` | 127 079 | 82 141 | 44 938 | 35,4 |
| `approveRequest` | 78 104 | 73 924 | 4 180 | 5,4 |

Вартість головного сценарію (613 733 газу) за цінами на 23.12.2026: 1 ETH = $1 520, 1 POL = $0,06. Для Arbitrum і Base не враховано плату за публікацію даних в Ethereum.

| Мережа | Ціна газу, гвей | Вартість у токені | Вартість, доларів |
|---|---:|---:|---:|
| Ethereum, звичайна ціна | 1 | 0,0006137 ETH | 0,93 |
| Ethereum, підвищена ціна | 8 | 0,0049099 ETH | 7,46 |
| Arbitrum One | 0,02 | 0,0000123 ETH | 0,019 |
| Base | 0,005 | 0,0000031 ETH | 0,005 |
| Polygon PoS | 272 | 0,1669354 POL | 0,010 |

---

## 6. Додаткові завдання
1. Порівняння вартості з Arbitrum One, Base і Polygon PoS: `scripts/gas-benchmark.ts`, графік `docs/l1_vs_l2_cost.png`.
2. Автоматичний запуск тестів, покриття і Slither після кожного надсилання змін: `.github/workflows/lr2-ci.yml`.
