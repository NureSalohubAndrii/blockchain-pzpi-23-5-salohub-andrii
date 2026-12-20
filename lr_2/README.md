# Лабораторна робота № 2: Реалізація блокчейн-частини системи
## Тема 33: Адаптивне керування правами доступу (Adaptive Access Control)

**Дисципліна:** Технологія блокчейн та машинне навчання (ТБЧ), 4-й курс  
**Студент:** Салогуб Андрій Сергійович, група ПЗПІ-23-5  
**Стек:** Solidity 0.8.24 (EVM Cancun), Hardhat 2.22, OpenZeppelin Contracts v5, TypeScript, Ethers v6, Slither

---

## 1. Що змінилося порівняно з ЛР 1 і чому

| Як було в проєкті (ЛР 1) | Як стало в реалізації (ЛР 2) | Чому змінено |
|---|---|---|
| `attachRecommendation` та `restrictUser` приймали лише `evidenceHash` | Додано `bytes32 modelVersion` та `bytes32 inputDataHash` (+ `uint16 anomalyScore` у `restrictUser`) | Гарантує відтворюваність і аудит ML-рішень: можна довести, яка версія моделі та на яких даних ухвалила вердикт |
| `RequestStatus` мав 4 стани без дедлайну (`PENDING`, `RECOMMENDED`, `APPROVED`, `REJECTED`) | Додано `deadline` та стани `NONE`, `EXPIRED`, `CANCELLED` із функціями `expireRequest()` і `cancelRequest()` | Унеможливлює нескінченне «зависання» заявок і реалізує суворий скінченний автомат (FSM) із контролем дедлайнів |
| Кастомні модифікатори доступу (`onlyAdmin`, `onlyOracle`) | OpenZeppelin `AccessControl` + `Pausable` на всіх 3 контрактах | Стандартна рольова модель (`DEFAULT_ADMIN_ROLE`, `ORACLE_ROLE`, `SECURITY_ADMIN_ROLE`, внутрішні ролі) та аварійна зупинка |
| Не було процедури ротації оракула | Додано `replaceOracle(address)` і `replaceTotpSigner(address)` | Атомарна заміна ключа при компрометації або плановій ротації |
| Неупаковані `uint256` поля та `string` причини | Ущільнені структури (`uint64`, `uint32`, `uint16`, `uint8`, `bool`), `bytes32` замість `string`, `immutable` посилання | Зменшення витрат газу на 32–40% і дотримання GDPR (жодних PII чи відкритих рядків on-chain) |
| У `AuditAndRestrictionOracle` зберігався лише `mapping(uint256 => bytes32)` для батчів | Упакована структура `AuditBatch` + публічна `view`-функція `verifyAuditLeaf()` | Дозволяє криптографічно перевіряти Merkle-докази аудит-логів безпосередньо в контракті |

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
│   ├── storage.ts                        # Позаланцюгове сховище файлів + перевірка цілісності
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
├── docs/
│   ├── gas_metrics.json
│   ├── gas_by_function.png
│   ├── gas_optimization.png
│   ├── l1_vs_l2_cost.png
│   └── slither_report.txt
└── .github/workflows/ci.yml              # CI: compile + test + coverage + Slither
```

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
- **Статичний аналіз (Slither 0.11.6):** 0 Critical / 0 High / 0 Reentrancy / 0 Access Control вразливостей; зафіксовано 2 Medium (хибнопозитивні: `incorrect-equality` на enum `RequestStatus.NONE`, `unused-return` для 3-го діагностичного параметра `ECDSA.tryRecover`) та 9 Low (`timestamp`, прийнятний ризик) — повний лог у `docs/slither_report.txt`.

---

## 5. Газ, оптимізації та порівняння L1 vs L2

### Оптимізації (до і після)
| Операція | До оптимізації (gas) | Після оптимізації (gas) | Економія (gas) | Економія (%) |
|---|---:|---:|---:|---:|
| `submitRequest` (Struct Packing + `uint64` + `unchecked`) | 221 962 | 132 258 | 89 704 | **-40.41%** |
| `attachRecommendation` (Packed slot + `bytes32` vs `string`) | 121 847 | 82 141 | 39 706 | **-32.59%** |
| `approveRequest` (`immutable` ACM + Custom Errors) | 76 319 | 73 924 | 2 395 | **-3.14%** |

### Вартість головного сценарію (`613 733 gas`, ETH = $3 000)
| Мережа | Ціна газу (gwei) | Вартість (ETH/POL) | Вартість (USD) |
|---|---:|---:|---:|
| Ethereum L1 (Normal) | 5.00 | 0.003069 ETH | **$9.2060** |
| Ethereum L1 (High) | 30.00 | 0.018412 ETH | **$55.2360** |
| Arbitrum One | 0.05 | 0.000031 ETH | **$0.0921** |
| Optimism | 0.02 | 0.000012 ETH | **$0.0368** |
| Base | 0.01 | 0.000006 ETH | **$0.0184** |
| Polygon PoS (POL @ $0.50) | 30.00 | 0.018412 POL | **$0.0092** |

---

## 6. Виконані додаткові завдання
1. **Порівняння вартості з мережами другого рівня (Arbitrum, Optimism, Base, Polygon)** із розрахунком у `scripts/gas-benchmark.ts` та графіком `docs/l1_vs_l2_cost.png`.
2. **Автоматичний запуск тестів, покриття та статичного аналізу Slither на кожен коміт** (`.github/workflows/ci.yml`).
