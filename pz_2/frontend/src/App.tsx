import React, { useState, useEffect, useCallback, useRef } from "react";
import { ethers, Contract } from "ethers";
import { useWeb3 } from "./hooks/useWeb3";
import deployedConfig from "./contracts/deployedContracts.json";
import { CrowdfundingPlatformABI, CreatorRegistryABI } from "./contracts/abi";
import "./styles.css";

interface CampaignItem {
  id: number;
  creator: string;
  deadline: number;
  state: number; // 0: Active, 1: Successful, 2: Failed, 3: Claimed
  fundsClaimed: boolean;
  goalAmount: string;
  raisedAmount: string;
  title: string;
  goalUsd?: string;
  userContribution?: string;
}

interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  title: string;
  text: string;
}

function formatRemainingTime(secondsLeft: number): string {
  if (secondsLeft <= 0) return "Термін завершено";
  if (secondsLeft < 60) return `Залишилось ${secondsLeft} сек.`;
  if (secondsLeft < 3600) return `Залишилось ${Math.ceil(secondsLeft / 60)} хв.`;
  if (secondsLeft < 86400) return `Залишилось ${Math.ceil(secondsLeft / 3600)} год.`;
  return `Залишилось ${Math.ceil(secondsLeft / 86400)} дн.`;
}

export function App() {
  const {
    state,
    connectWallet,
    selectAccount,
    requestAccountPermissions,
    runWithAuthorizationRetry,
    switchNetworkToSepolia,
    switchNetworkToLocalhost,
    decodeContractError,
    refreshAccountData,
    getProvider,
  } = useWeb3();

  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [chainTimestamp, setChainTimestamp] = useState<number>(Math.floor(Date.now() / 1000));
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);

  // Локальні стани завантаження конкретних дій (спінери прямо в кнопках)
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [pendingPhase, setPendingPhase] = useState<"wallet" | "chain">("wallet");

  // Тости (правий нижній кут)
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);

  // Поля форм та інлайн-помилки валідації під інпутами
  const [newTitle, setNewTitle] = useState("");
  const [newGoal, setNewGoal] = useState("0.01");
  const [newDurationVal, setNewDurationVal] = useState("5");
  const [durationUnit, setDurationUnit] = useState<"minutes" | "days">("minutes");
  const [formErrors, setFormErrors] = useState<{
    title?: string;
    goal?: string;
    duration?: string;
  }>({});

  const [verifyAddress, setVerifyAddress] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [contribAmounts, setContribAmounts] = useState<{ [id: number]: string }>({});
  const [contribErrors, setContribErrors] = useState<{ [id: number]: string | undefined }>({});

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const isBusy = pendingAction !== null;

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastItem["kind"], title: string, text: string) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, kind, title, text }]);
      const ttl = kind === "error" ? 8000 : 4500;
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    []
  );

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (state.error) {
      pushToast("error", "MetaMask", state.error);
    }
  }, [state.error, pushToast]);

  const expectedChainId = deployedConfig.chainId;
  const isSepolia = state.chainId === 11155111;
  const isLocalhost = state.chainId === 31337;
  const isExpectedNetwork = state.chainId === expectedChainId;

  const fetchCampaigns = useCallback(async () => {
    const provider = getProvider();
    if (!provider) return;

    try {
      setLoadingCampaigns(true);
      const latestBlock = await provider.getBlock("latest");
      if (latestBlock) {
        setChainTimestamp(Number(latestBlock.timestamp));
      }

      const platformContract = new Contract(
        deployedConfig.contracts.CrowdfundingPlatform,
        CrowdfundingPlatformABI,
        provider
      );

      const totalCount = await platformContract.campaignCount();
      const count = Number(totalCount);

      if (count === 0) {
        setCampaigns([]);
        setLoadingCampaigns(false);
        return;
      }

      const rawList = await platformContract.getCampaigns(0, count);

      const formatted: CampaignItem[] = await Promise.all(
        rawList.map(async (c: any) => {
          const id = Number(c.id);
          let goalUsd = "N/A";
          let userContribution = "0";

          try {
            const usdCents = await platformContract.getCampaignGoalInUsd(id);
            if (Number(usdCents) > 0) {
              goalUsd = (Number(usdCents) / 100).toLocaleString("en-US", {
                style: "currency",
                currency: "USD",
              });
            }
          } catch {
            goalUsd = "N/A";
          }

          if (state.account) {
            try {
              const myContribWei = await platformContract.getContribution(id, state.account);
              userContribution = ethers.formatEther(myContribWei);
            } catch {}
          }

          return {
            id,
            creator: c.creator,
            deadline: Number(c.deadline),
            state: Number(c.state),
            fundsClaimed: Boolean(c.fundsClaimed),
            goalAmount: ethers.formatEther(c.goalAmount),
            raisedAmount: ethers.formatEther(c.raisedAmount),
            title: c.title,
            goalUsd,
            userContribution,
          };
        })
      );

      setCampaigns(formatted);
      setLoadingCampaigns(false);
    } catch (err: any) {
      console.error("Помилка читання списку зборів:", err);
      setLoadingCampaigns(false);
    }
  }, [getProvider, state.account]);

  useEffect(() => {
    const provider = getProvider();
    if (!provider || !isExpectedNetwork) return;

    fetchCampaigns();

    let platformContract: Contract | null = null;
    let registryContract: Contract | null = null;

    try {
      platformContract = new Contract(
        deployedConfig.contracts.CrowdfundingPlatform,
        CrowdfundingPlatformABI,
        provider
      );
      registryContract = new Contract(
        deployedConfig.contracts.CreatorRegistry,
        CreatorRegistryABI,
        provider
      );

      const onUpdate = () => {
        fetchCampaigns();
        if (state.account) refreshAccountData(state.account, provider);
      };

      platformContract.on("ContributionMade", onUpdate);
      platformContract.on("CampaignCreated", onUpdate);
      platformContract.on("FundsClaimed", onUpdate);
      platformContract.on("RefundClaimed", onUpdate);
      platformContract.on("Paused", onUpdate);
      platformContract.on("Unpaused", onUpdate);
      registryContract.on("CreatorVerified", onUpdate);
      registryContract.on("CreatorRegistered", onUpdate);
    } catch (e) {
      console.warn("Не вдалося підписатися на події:", e);
    }

    return () => {
      platformContract?.removeAllListeners();
      registryContract?.removeAllListeners();
    };
  }, [fetchCampaigns, getProvider, refreshAccountData, state.account, isExpectedNetwork]);

  const handleRegisterAsCreator = async () => {
    try {
      setPendingAction("register");
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const registry = new Contract(
          deployedConfig.contracts.CreatorRegistry,
          CreatorRegistryABI,
          signer
        );
        const tx = await registry.registerCreator("ipfs://creator-application-profile");
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast("success", "Заявку подано", "Очікуйте верифікації модератором.");
    } catch (err: any) {
      pushToast("error", "Помилка реєстрації", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleVerifyCreator = async (targetAddr: string, actionKey: "verify-self" | "verify-addr") => {
    const trimmed = targetAddr.trim();
    if (!ethers.isAddress(trimmed)) {
      if (actionKey === "verify-addr") {
        setVerifyError("Введіть коректну Ethereum-адресу формату 0x… (42 символи).");
      }
      return;
    }
    setVerifyError(null);

    try {
      setPendingAction(actionKey);
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const registry = new Contract(
          deployedConfig.contracts.CreatorRegistry,
          CreatorRegistryABI,
          signer
        );
        const tx = await registry.verifyCreator(trimmed);
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast(
        "success",
        "Автора верифіковано",
        `Акаунт ${trimmed.slice(0, 6)}…${trimmed.slice(-4)} отримав CREATOR_ROLE.`
      );
      if (actionKey === "verify-addr") setVerifyAddress("");
    } catch (err: any) {
      pushToast("error", "Помилка верифікації", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleTogglePause = async () => {
    const wasPaused = state.isPaused;
    try {
      setPendingAction("pause");
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const platform = new Contract(
          deployedConfig.contracts.CrowdfundingPlatform,
          CrowdfundingPlatformABI,
          signer
        );
        const tx = wasPaused ? await platform.unpause() : await platform.pause();
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast(
        "success",
        wasPaused ? "Паузу знято" : "Аварійна пауза активна",
        wasPaused
          ? "Прийом внесків та створення кампаній відновлено."
          : "Критичні операції тимчасово заблоковано."
      );
    } catch (err: any) {
      pushToast("error", "Помилка керування паузою", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();

    const nextErrors: { title?: string; goal?: string; duration?: string } = {};
    if (!newTitle.trim()) {
      nextErrors.title = "Вкажіть назву кампанії.";
    }
    const goalNum = Number(newGoal);
    if (newGoal.trim() === "" || Number.isNaN(goalNum) || goalNum < 0) {
      nextErrors.goal = "Введіть коректну суму в ETH.";
    }
    const durNum = Number(newDurationVal);
    if (newDurationVal.trim() === "" || Number.isNaN(durNum) || durNum < 1) {
      nextErrors.duration = "Тривалість має бути щонайменше 1.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setFormErrors(nextErrors);
      return;
    }
    setFormErrors({});

    try {
      setPendingAction("create");
      setPendingPhase("wallet");

      const goalWei = ethers.parseEther(newGoal);
      const multiplier = durationUnit === "minutes" ? 60 : 24 * 3600;
      const durationSec = Math.floor(durNum * multiplier);

      await runWithAuthorizationRetry(async ({ signer }) => {
        const platform = new Contract(
          deployedConfig.contracts.CrowdfundingPlatform,
          CrowdfundingPlatformABI,
          signer
        );
        const tx = await platform.createCampaign(newTitle.trim(), goalWei, durationSec);
        setPendingPhase("chain");
        await tx.wait();
      });

      pushToast("success", "Кампанію створено", `«${newTitle.trim()}» опубліковано в блокчейні.`);
      setNewTitle("");
      await fetchCampaigns();
    } catch (err: any) {
      pushToast("error", "Не вдалося створити кампанію", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleContribute = async (campaignId: number) => {
    const amountEth = (contribAmounts[campaignId] ?? "0.01").trim();
    const num = Number(amountEth);
    if (amountEth === "" || Number.isNaN(num) || num < 0) {
      setContribErrors((prev) => ({
        ...prev,
        [campaignId]: "Введіть коректну суму в ETH.",
      }));
      return;
    }
    setContribErrors((prev) => ({ ...prev, [campaignId]: undefined }));

    try {
      setPendingAction(`contribute-${campaignId}`);
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const platform = new Contract(
          deployedConfig.contracts.CrowdfundingPlatform,
          CrowdfundingPlatformABI,
          signer
        );
        const tx = await platform.contribute(campaignId, {
          value: ethers.parseEther(amountEth),
        });
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast(
        "success",
        "Внесок підтверджено",
        `Переказано ${amountEth} ETH. Нараховано ${(num * 100).toFixed(2)} CRT.`
      );
      await fetchCampaigns();
    } catch (err: any) {
      pushToast("error", "Помилка внеску", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleClaimFunds = async (campaignId: number) => {
    try {
      setPendingAction(`claim-${campaignId}`);
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const platform = new Contract(
          deployedConfig.contracts.CrowdfundingPlatform,
          CrowdfundingPlatformABI,
          signer
        );
        const tx = await platform.claimFunds(campaignId);
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast("success", "Кошти виплачено", "Зібрані ETH переказано на гаманець автора.");
      await fetchCampaigns();
    } catch (err: any) {
      pushToast("error", "Помилка виведення", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const handleClaimRefund = async (campaignId: number) => {
    try {
      setPendingAction(`refund-${campaignId}`);
      setPendingPhase("wallet");

      await runWithAuthorizationRetry(async ({ provider, signer, account }) => {
        const platform = new Contract(
          deployedConfig.contracts.CrowdfundingPlatform,
          CrowdfundingPlatformABI,
          signer
        );
        const tx = await platform.claimRefund(campaignId);
        setPendingPhase("chain");
        await tx.wait();
        await refreshAccountData(account, provider);
      });

      pushToast("success", "Внесок повернуто", "ETH успішно повернено на ваш гаманець.");
      await fetchCampaigns();
    } catch (err: any) {
      pushToast("error", "Помилка повернення", decodeContractError(err));
    } finally {
      setPendingAction(null);
    }
  };

  const pendingLabel = pendingPhase === "wallet" ? "Підпис…" : "Підтвердження…";

  const nowSec = Math.max(chainTimestamp, Math.floor(Date.now() / 1000));

  const networkLabel = isSepolia
    ? "Sepolia Testnet"
    : isLocalhost
    ? "Hardhat Localhost"
    : state.chainId
    ? `Мережа #${state.chainId}`
    : "Не підключено";

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark">CT</span>
            <h1>CrowdTrust</h1>
            <span className={`pill ${isExpectedNetwork ? "pill-ok" : "pill-warn"}`}>
              <span className="pill-dot" />
              {networkLabel}
            </span>
            {state.isPaused && (
              <span className="pill pill-danger">
                <span className="pill-dot" />
                Пауза активна
              </span>
            )}
          </div>

          <div className="topbar-actions">
            {state.account && isExpectedNetwork && (
              <button
                className="btn btn-secondary"
                onClick={() => {
                  fetchCampaigns();
                  const p = getProvider();
                  if (p && state.account) refreshAccountData(state.account, p);
                }}
                disabled={loadingCampaigns}
              >
                {loadingCampaigns && <span className="spinner" />}
                Оновити
              </button>
            )}
            {!state.account ? (
              <button
                className="btn btn-primary"
                onClick={connectWallet}
                disabled={state.isConnecting}
              >
                {state.isConnecting && <span className="spinner" />}
                {state.isConnecting ? "Підключення…" : "Підключити MetaMask"}
              </button>
            ) : !isExpectedNetwork ? (
              <button
                className="btn btn-danger"
                onClick={
                  expectedChainId === 31337 ? switchNetworkToLocalhost : switchNetworkToSepolia
                }
              >
                Перемкнути на {expectedChainId === 31337 ? "Localhost 8545" : "Sepolia"}
              </button>
            ) : (
              <div className="account-menu-wrap" ref={accountMenuRef}>
                <button
                  type="button"
                  className="account-trigger mono"
                  onClick={() => setAccountMenuOpen((o) => !o)}
                >
                  <span className="account-dot" />
                  <span>
                    {state.account.slice(0, 6)}…{state.account.slice(-4)}
                  </span>
                  <svg
                    className={`account-chevron ${accountMenuOpen ? "open" : ""}`}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>

                {accountMenuOpen && (
                  <div className="account-dropdown">
                    <div className="account-dropdown-label">
                      Підключені акаунти ({state.accounts.length})
                    </div>
                    {state.accounts.map((addr, idx) => {
                      const isActive = addr.toLowerCase() === state.account!.toLowerCase();
                      return (
                        <button
                          key={addr}
                          type="button"
                          className={`account-option ${isActive ? "active" : ""}`}
                          onClick={async () => {
                            setAccountMenuOpen(false);
                            if (!isActive) {
                              await selectAccount(addr);
                            }
                          }}
                        >
                          <span className="account-option-left">
                            <span className="account-option-index">#{idx + 1}</span>
                            <span className="mono">
                              {addr.slice(0, 8)}…{addr.slice(-6)}
                            </span>
                          </span>
                          {isActive && <span>✓</span>}
                        </button>
                      );
                    })}
                    <div className="account-divider" />
                    <button
                      type="button"
                      className="account-action"
                      onClick={async () => {
                        setAccountMenuOpen(false);
                        try {
                          await requestAccountPermissions();
                        } catch (err: any) {
                          pushToast("error", "MetaMask", decodeContractError(err));
                        }
                      }}
                    >
                      Керувати акаунтами в MetaMask…
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="container">
        {state.account && !isExpectedNetwork && (
          <div className="alert alert-danger">
            Контракти розгорнуті в мережі <strong>{deployedConfig.network}</strong> (Chain ID{" "}
            {expectedChainId}), а MetaMask зараз у мережі Chain ID {state.chainId}. Перемкніть
            мережу кнопкою зверху.
          </div>
        )}

        {state.account && (
          <section className="account-strip">
            <div className="stats-row">
              <div className="stat-item">
                <span className="stat-label">Баланс ETH</span>
                <span className="stat-val">{state.ethBalance} ETH</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Токени винагороди</span>
                <span className="stat-val accent">{state.crtBalance} CRT</span>
              </div>
              <div className="stat-item">
                <span className="stat-label">Статус автора</span>
                <div>
                  <span
                    className={`pill ${
                      state.isVerifiedCreator
                        ? "pill-ok"
                        : state.isRegisteredCreator
                        ? "pill-info"
                        : "pill-warn"
                    }`}
                  >
                    <span className="pill-dot" />
                    {state.isVerifiedCreator
                      ? "Верифікований"
                      : state.isRegisteredCreator
                      ? "Очікує верифікації"
                      : "Неверифікований"}
                  </span>
                </div>
              </div>
            </div>

            <div className="topbar-actions">
              {!state.isVerifiedCreator && !state.isRegisteredCreator && (
                <button
                  className="btn btn-secondary"
                  onClick={handleRegisterAsCreator}
                  disabled={isBusy || !isExpectedNetwork}
                >
                  {pendingAction === "register" && <span className="spinner" />}
                  {pendingAction === "register" ? pendingLabel : "Подати заявку автора"}
                </button>
              )}
              {state.isVerifier && state.isRegisteredCreator && !state.isVerifiedCreator && (
                <button
                  className="btn btn-success"
                  onClick={() => handleVerifyCreator(state.account!, "verify-self")}
                  disabled={isBusy || !isExpectedNetwork}
                >
                  {pendingAction === "verify-self" && <span className="spinner" />}
                  {pendingAction === "verify-self" ? pendingLabel : "Верифікувати себе"}
                </button>
              )}
            </div>
          </section>
        )}

        {state.account && isExpectedNetwork && (state.isVerifier || state.isPlatformOwner) && (
          <section className="admin-bar">
            <div className="admin-bar-title">Панель модератора / адміністратора</div>
            <div className="admin-controls" style={{ alignItems: "flex-start" }}>
              {state.isVerifier && (
                <div style={{ flex: "1 1 280px" }}>
                  <input
                    type="text"
                    className={`form-input mono ${verifyError ? "input-error" : ""}`}
                    placeholder="0x… адреса автора для верифікації"
                    value={verifyAddress}
                    onChange={(e) => {
                      setVerifyAddress(e.target.value);
                      if (verifyError) setVerifyError(null);
                    }}
                  />
                  {verifyError && <div className="field-error">{verifyError}</div>}
                </div>
              )}
              {state.isVerifier && (
                <button
                  className="btn btn-success"
                  onClick={() => handleVerifyCreator(verifyAddress, "verify-addr")}
                  disabled={isBusy || !verifyAddress.trim()}
                >
                  {pendingAction === "verify-addr" && <span className="spinner" />}
                  {pendingAction === "verify-addr" ? pendingLabel : "Верифікувати автора"}
                </button>
              )}
              {state.isPlatformOwner && (
                <button
                  className={state.isPaused ? "btn btn-accent" : "btn btn-danger"}
                  onClick={handleTogglePause}
                  disabled={isBusy}
                >
                  {pendingAction === "pause" && <span className="spinner" />}
                  {pendingAction === "pause"
                    ? pendingLabel
                    : state.isPaused
                    ? "Зняти паузу"
                    : "Аварійна пауза"}
                </button>
              )}
            </div>
          </section>
        )}

        <div className="layout-grid">
          <section className="card">
            <h2 className="card-title">Нова кампанія</h2>
            <p className="card-subtitle">Вкажіть ціль збору в ETH та тривалість кампанії</p>

            <form onSubmit={handleCreateCampaign} noValidate>
              <div className="form-group">
                <label>Назва проєкту</label>
                <input
                  type="text"
                  className={`form-input ${formErrors.title ? "input-error" : ""}`}
                  placeholder="Напр., Закупівля FPV-дронів"
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    if (formErrors.title) setFormErrors((p) => ({ ...p, title: undefined }));
                  }}
                />
                {formErrors.title && <div className="field-error">{formErrors.title}</div>}
              </div>

              <div className="form-group">
                <label>Фінансова мета (ETH)</label>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  className={`form-input mono ${formErrors.goal ? "input-error" : ""}`}
                  value={newGoal}
                  onChange={(e) => {
                    setNewGoal(e.target.value);
                    if (formErrors.goal) setFormErrors((p) => ({ ...p, goal: undefined }));
                  }}
                />
                {formErrors.goal && <div className="field-error">{formErrors.goal}</div>}
              </div>

              <div className="form-group">
                <label>Тривалість</label>
                <div className="inline-fields">
                  <input
                    type="number"
                    min="1"
                    className={`form-input mono ${formErrors.duration ? "input-error" : ""}`}
                    value={newDurationVal}
                    onChange={(e) => {
                      setNewDurationVal(e.target.value);
                      if (formErrors.duration)
                        setFormErrors((p) => ({ ...p, duration: undefined }));
                    }}
                  />
                  <select
                    className="form-input"
                    style={{ width: "130px" }}
                    value={durationUnit}
                    onChange={(e) => setDurationUnit(e.target.value as "minutes" | "days")}
                  >
                    <option value="minutes">хвилин</option>
                    <option value="days">днів</option>
                  </select>
                </div>
                {formErrors.duration && <div className="field-error">{formErrors.duration}</div>}
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: "100%", marginTop: "4px" }}
                disabled={!state.account || !isExpectedNetwork || isBusy}
              >
                {pendingAction === "create" && <span className="spinner" />}
                {pendingAction === "create" ? pendingLabel : "Опублікувати кампанію"}
              </button>

              {state.account && !state.isVerifiedCreator && (
                <p className="form-hint">
                  Акаунт не має ролі CREATOR_ROLE — спроба публікації поверне помилку контракту.
                </p>
              )}
            </form>
          </section>

          <section>
            <div className="section-header">
              <h2>Кампанії</h2>
              <span className="section-count">Усього: {campaigns.length}</span>
            </div>

            {loadingCampaigns && campaigns.length === 0 ? (
              <div className="empty-state">Завантаження даних із блокчейну…</div>
            ) : campaigns.length === 0 ? (
              <div className="empty-state">
                Поки що немає жодної кампанії. Підключіть верифікований гаманець і створіть першу.
              </div>
            ) : (
              <div className="campaign-list">
                {campaigns.map((c) => {
                  const isExpired = nowSec > c.deadline;
                  const raisedNum = Number(c.raisedAmount);
                  const goalNum = Number(c.goalAmount);
                  const percent = Math.min(100, Math.round((raisedNum / goalNum) * 100)) || 0;
                  const isGoalReached = raisedNum >= goalNum;
                  const isClaimed = c.state === 3 || c.fundsClaimed;

                  const isCreator = state.account?.toLowerCase() === c.creator.toLowerCase();
                  const hasMyContribution = Number(c.userContribution || 0) > 0;

                  const canContribute = !isExpired;
                  const canClaimFunds = isExpired && isGoalReached && isCreator && !isClaimed;
                  const canClaimRefund = isExpired && !isGoalReached && hasMyContribution;
                  const hasActions = canContribute || canClaimFunds || canClaimRefund;

                  const pillClass =
                    isClaimed || c.state === 1 || (isExpired && isGoalReached)
                      ? "pill-ok"
                      : isExpired && !isGoalReached
                      ? "pill-danger"
                      : "pill-info";

                  const pillText = isClaimed
                    ? "Виплачено автору"
                    : c.state === 1 || (isExpired && isGoalReached)
                    ? "Успішна"
                    : isExpired && !isGoalReached
                    ? "Провалена"
                    : "Активна";

                  const contribKey = `contribute-${c.id}`;
                  const claimKey = `claim-${c.id}`;
                  const refundKey = `refund-${c.id}`;

                  return (
                    <article key={c.id} className="campaign-card">
                      <div className="campaign-header">
                        <div>
                          <div className="campaign-title">
                            #{c.id} {c.title}
                          </div>
                          <div className="campaign-meta mono">
                            Автор: {c.creator.slice(0, 6)}…{c.creator.slice(-4)}
                          </div>
                        </div>

                        <span className={`pill ${pillClass}`}>
                          <span className="pill-dot" />
                          {pillText}
                        </span>
                      </div>

                      <div className="progress-track">
                        <div
                          className={`progress-fill ${isGoalReached ? "done" : ""}`}
                          style={{ width: `${percent}%` }}
                        />
                      </div>

                      <div className="campaign-stats">
                        <div>
                          <strong>{c.raisedAmount} ETH</strong> з {c.goalAmount} ETH ({percent}%)
                          {c.goalUsd && c.goalUsd !== "N/A" && (
                            <span className="usd-tag">≈ {c.goalUsd}</span>
                          )}
                        </div>
                        <div>{formatRemainingTime(c.deadline - nowSec)}</div>
                      </div>

                      {hasMyContribution && (
                        <div className="my-contrib">
                          Ваш внесок: <strong>{c.userContribution} ETH</strong>
                        </div>
                      )}

                      {hasActions && (
                        <div className="campaign-actions">
                          {canContribute && (
                            <div>
                              <div className="inline-fields">
                                <input
                                  type="number"
                                  step="0.005"
                                  min="0"
                                  className={`form-input mono amount-input ${
                                    contribErrors[c.id] ? "input-error" : ""
                                  }`}
                                  value={contribAmounts[c.id] ?? "0.01"}
                                  onChange={(e) => {
                                    setContribAmounts({
                                      ...contribAmounts,
                                      [c.id]: e.target.value,
                                    });
                                    if (contribErrors[c.id]) {
                                      setContribErrors((p) => ({ ...p, [c.id]: undefined }));
                                    }
                                  }}
                                />
                                <button
                                  className="btn btn-accent"
                                  onClick={() => handleContribute(c.id)}
                                  disabled={!state.account || !isExpectedNetwork || isBusy}
                                >
                                  {pendingAction === contribKey && <span className="spinner" />}
                                  {pendingAction === contribKey
                                    ? pendingLabel
                                    : "Підтримати (+100 CRT/ETH)"}
                                </button>
                              </div>
                              {contribErrors[c.id] && (
                                <div className="field-error">{contribErrors[c.id]}</div>
                              )}
                            </div>
                          )}

                          {canClaimFunds && (
                            <button
                              className="btn btn-success"
                              onClick={() => handleClaimFunds(c.id)}
                              disabled={isBusy}
                            >
                              {pendingAction === claimKey && <span className="spinner" />}
                              {pendingAction === claimKey
                                ? pendingLabel
                                : `Вивести зібрані кошти (${c.raisedAmount} ETH)`}
                            </button>
                          )}

                          {canClaimRefund && (
                            <button
                              className="btn btn-danger"
                              onClick={() => handleClaimRefund(c.id)}
                              disabled={isBusy}
                            >
                              {pendingAction === refundKey && <span className="spinner" />}
                              {pendingAction === refundKey
                                ? pendingLabel
                                : `Повернути внесок (${c.userContribution} ETH)`}
                            </button>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              <span className="toast-dot" />
              <div className="toast-body">
                <div className="toast-title">{t.title}</div>
                <div className="toast-text">{t.text}</div>
              </div>
              <button
                type="button"
                className="toast-close"
                aria-label="Закрити"
                onClick={() => dismissToast(t.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export default App;
