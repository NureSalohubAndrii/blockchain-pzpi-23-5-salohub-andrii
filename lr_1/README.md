# Лабораторна робота №1: Аналіз предметної області та проєктування системи
## Тема 33: Адаптивне керування правами доступу (Adaptive Access Control)

**Дисципліна:** Технологія блокчейн та машинне навчання (ТБЧ), 4-й курс  
**Кафедра:** Програмна інженерія, ХНУРЕ  
**Студент:** Салогуб Андрій Сергійович, група ПЗПІ-23-5  
**Викладач:** доцент кафедри ПІ Терещенко Ганна Юріївна  
**Репозиторій:** [https://github.com/NureSalohubAndrii/blockchain-pzpi-23-5-salohub-andrii/tree/main/lr_1](https://github.com/NureSalohubAndrii/blockchain-pzpi-23-5-salohub-andrii/tree/main/lr_1)  

---

## 📌 1. Загальний опис проєкту
Проєкт реалізує децентралізовану систему адаптивного керування правами доступу (Risk- & Adaptive Access Control) для міжорганізаційних і консорціумних середовищ на стику смарт-контрактів **Ethereum (EVM / Solidity)** та моделей машинного навчання (**HistGradientBoostingClassifier** із M-estimate Target Encoding та **Isolation Forest**).

### Ключові можливості:
1. **Зберігання ролей та прав у ланцюгу (TTL):** Права користувача надаються на строго обмежений проміжок часу (`expirationTimestamp`) та перевіряються безкоштовним `view`-викликом `checkAccess()` у смарт-контракті.
2. **ШІ-рекомендації для заявок на доступ:** Модель `HistGradientBoostingClassifier` (`scikit-learn`), навчена на реальному датасеті Amazon Employee Access Challenge (OpenML ID: 4135, 32 769 записів, 7 518 унікальних ресурсів), досягає **ROC-AUC = 0.8608** (5-Fold Stratified CV), а після додавання пар ознак **0.8880**, і радить власнику ресурсу схвалити чи відхилити запит.
3. **Автоматичне обмеження доступу оракулом при аномаліях:** Нетипові нічні сплески запитів у потоці телеметрії сесій фіксуються моделлю **Isolation Forest** (прототиповано на синтетичній телеметрії сесій із реалістичним шумом: **ROC-AUC = 0.9981**, **F1 = 0.9778** на відкладеній тестовій вибірці за порога 0.63), після чого off-chain оракул викликає `restrictUser()` із числовим кодом причини `reasonCode`.
4. **Двофакторна автентифікація (TOTP 2FA) із розділенням ключів:** Для зняття обмежень вимагається транзакція з гаманця Адміністратора безпеки (`msg.sender == securityAdmin`) **разом** із криптографічним підписом ізольованого сервісу 2FA (RFC 6238 TOTP) та захистом від Replay-атак (`usedTOTPProofs`). Адміністративне управління контрактами передбачається через Multi-Sig (2-of-3).
5. **Масштабований журнал аудиту (Merkle Batching):** Замість запису кожного HTTP-звернення в блокчейн, критичні інциденти фіксуються on-chain, а детальні сесійні логи періодично якоряться в контракті через `anchorAuditBatch(merkleRoot, recordCount, ...)`.

---

## 🏛️ 2. Архітектура репозиторію
```
lr_1/
├── contracts/                        # Інтерфейси смарт-контрактів на Solidity v0.8.24
│   ├── AccessControlManager.sol      # Управління правами з TTL та статусами обмежень
│   ├── AccessRequestManager.sol      # Подання заявок, збереження ШІ-рекомендацій, схвалення
│   └── AuditAndRestrictionOracle.sol # Інциденти, Merkle-якоріння аудиту та 2FA TOTP
├── ml/                               # Підсистема машинного навчання та аналітики
│   ├── eda_and_training.ipynb        # Jupyter Notebook із відтворюваним EDA та моделями
│   └── amazon_employee_access.csv    # Датасет Amazon Employee Access Challenge (32 769 рядків)
├── diagrams/                         # UML-діаграми (.drawio, .png)
├── plots/                            # Графіки EDA, ROC-криві та матриці помилок (створює ноутбук)
├── oracle/                           # Каталог для сервісу-оракула (ЛР 3)
├── test/                             # Каталог для тестів Hardhat (ЛР 2)
├── .env.example                      # Шаблон змінних середовища
├── .gitignore                        # Правила ігнорування артефактів збірки та ключів
└── README.md                         # Документація проєкту
```

---

## 🚀 3. Швидкий старт

### 1) Налаштування оточення
```bash
cp .env.example .env
```
Заповніть приватні ключі тестових гаманців (`ORACLE_PRIVATE_KEY`, `TOTP_SIGNER_PRIVATE_KEY`) та RPC URL мережі Sepolia (Alchemy/Infura).

### 2) Запуск аналізу даних та моделей ML
```bash
pip install pandas scikit-learn matplotlib numpy skl2onnx onnxruntime jupyter
jupyter notebook ml/eda_and_training.ipynb
```

### 3) Компіляція смарт-контрактів (ЛР 2)
```bash
npm install --save-dev hardhat @nomicfoundation/hardhat-toolbox
npx hardhat compile
```
