import { useState, useEffect, useCallback } from "react";
import { ethers, BrowserProvider, Contract, Interface, JsonRpcSigner } from "ethers";
import deployedConfig from "../contracts/deployedContracts.json";
import {
  CrowdfundingPlatformABI,
  RewardTokenABI,
  CreatorRegistryABI,
} from "../contracts/abi";

export interface Web3State {
  account: string | null;
  accounts: string[];
  chainId: number | null;
  ethBalance: string;
  crtBalance: string;
  isRegisteredCreator: boolean;
  isVerifiedCreator: boolean;
  isVerifier: boolean;
  isPlatformOwner: boolean;
  isPaused: boolean;
  isConnecting: boolean;
  error: string | null;
}

const combinedErrorInterface = new Interface([
  ...CrowdfundingPlatformABI.filter((entry) => entry.startsWith("error ")),
  ...CreatorRegistryABI.filter((entry) => entry.startsWith("error ")),
  ...RewardTokenABI.filter((entry) => entry.startsWith("error ")),
]);

const ERROR_MESSAGES: Record<string, string> = {
  NotVerifiedCreator:
    "Помилка: ви не маєте підтвердженого статусу автора у реєстрі (CREATOR_ROLE) або не є автором цієї кампанії.",
  InvalidAddress: "Помилка: вказано некоректну (нульову) адресу контракту або гаманця.",
  InvalidCreatorAddress: "Помилка: вказано некоректну (нульову) адресу автора.",
  CreatorAlreadyRegistered: "Помилка: цей акаунт уже подав заявку на реєстрацію автора.",
  CreatorNotRegistered: "Помилка: користувач ще не подав заявку на реєстрацію автора.",
  CreatorNotVerified: "Помилка: профіль автора ще не верифіковано модератором.",
  InvalidCampaignGoal: "Помилка: ціль збору повинна бути суворо більшою за нуль.",
  InvalidDuration: "Помилка: тривалість збору повинна перевищувати 0 секунд.",
  CampaignNotFound: "Помилка: кампанію з таким ідентифікатором не знайдено.",
  CampaignNotActive: "Помилка: кампанія більше не активна.",
  ZeroContribution: "Помилка: сума внеску повинна бути більшою за 0 ETH.",
  CampaignAlreadyEnded: "Помилка: дедлайн збору вже минув, нові внески не приймаються.",
  CampaignStillActive:
    "Помилка: кампанія ще активна. Виплати та повернення можливі лише після дедлайну.",
  GoalNotReached: "Помилка: ціль збору не досягнута, автор не може зняти кошти.",
  GoalAlreadyMet: "Помилка: кампанія успішна, повернення внесків неможливе.",
  NoContributionToRefund:
    "Помилка: у вас немає внесків для повернення або ви вже забрали свій баланс.",
  FundsAlreadyClaimed: "Помилка: автор уже вивів зібрані кошти за цією кампанією.",
  TransferFailed: "Помилка: не вдалося переказати ETH на адресу отримувача.",
  EnforcedPause:
    "Помилка: платформа перебуває в стані аварійної паузи (Circuit Breaker) на час аудиту безпеки.",
  ExpectedPause: "Помилка: платформа зараз не перебуває на паузі.",
  OwnableUnauthorizedAccount:
    "Помилка: ця адміністративна дія доступна лише власнику платформи.",
  AccessControlUnauthorizedAccount:
    "Помилка: у вашого акаунта недостатньо прав (ролі) для виконання цієї операції.",
  ReentrancyGuardReentrantCall: "Помилка: заблоковано повторний вхід (ReentrancyGuard).",
  UnauthorizedMinter: "Помилка: карбування токенів дозволено лише контракту платформи.",
};

function collectErrorSignals(err: any): { hexCandidates: string[]; messages: string[] } {
  const hexCandidates: string[] = [];
  const messages: string[] = [];
  const visited = new Set<any>();

  const walk = (node: any, depth: number) => {
    if (!node || depth > 7) return;
    if (typeof node === "string") {
      messages.push(node);
      const hexMatches = node.match(/0x[0-9a-fA-F]{8,}/g);
      if (hexMatches) {
        hexCandidates.push(...hexMatches);
      }
      return;
    }
    if (typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    for (const key of [
      "data",
      "message",
      "reason",
      "shortMessage",
      "error",
      "info",
      "revert",
      "originalError",
      "cause",
    ]) {
      if (key in node && node[key] !== undefined && node[key] !== null) {
        walk(node[key], depth + 1);
      }
    }
  };

  walk(err, 0);
  return { hexCandidates, messages };
}

export function isUnauthorizedError(err: any): boolean {
  const code = err?.code ?? err?.info?.error?.code ?? err?.error?.code;
  if (code === 4100) return true;
  const { messages } = collectErrorSignals(err);
  return messages.some((m) => m.toLowerCase().includes("has not been authorized"));
}

export function useWeb3() {
  const [state, setState] = useState<Web3State>({
    account: null,
    accounts: [],
    chainId: null,
    ethBalance: "0",
    crtBalance: "0",
    isRegisteredCreator: false,
    isVerifiedCreator: false,
    isVerifier: false,
    isPlatformOwner: false,
    isPaused: false,
    isConnecting: false,
    error: null,
  });

  const getProvider = useCallback(() => {
    if (typeof window !== "undefined" && (window as any).ethereum) {
      return new BrowserProvider((window as any).ethereum);
    }
    return null;
  }, []);

  const refreshAccountData = useCallback(
    async (account: string, provider: BrowserProvider, knownAccounts?: string[]) => {
    try {
      const [network, balanceWei] = await Promise.all([
        provider.getNetwork(),
        provider.getBalance(account),
      ]);
      const currentChainId = Number(network.chainId);
      const ethBal = ethers.formatEther(balanceWei);

      let crtBal = "0";
      let isRegistered = false;
      let isVerified = false;
      let isVerifier = false;
      let isOwner = false;
      let paused = false;

      if (currentChainId === deployedConfig.chainId) {
        try {
          const tokenContract = new Contract(
            deployedConfig.contracts.RewardToken,
            RewardTokenABI,
            provider
          );
          const crtWei = await tokenContract.balanceOf(account);
          crtBal = ethers.formatEther(crtWei);
        } catch (e) {
          console.warn("RewardToken недоступний:", e);
        }

        try {
          const registryContract = new Contract(
            deployedConfig.contracts.CreatorRegistry,
            CreatorRegistryABI,
            provider
          );
          const [profile, verified, verifierRole] = await Promise.all([
            registryContract.getCreatorProfile(account),
            registryContract.isCreatorVerified(account),
            registryContract.VERIFIER_ROLE(),
          ]);
          isRegistered = Boolean(profile.isRegistered);
          isVerified = Boolean(verified);
          isVerifier = Boolean(await registryContract.hasRole(verifierRole, account));
        } catch (e) {
          console.warn("CreatorRegistry недоступний:", e);
        }

        try {
          const platformContract = new Contract(
            deployedConfig.contracts.CrowdfundingPlatform,
            CrowdfundingPlatformABI,
            provider
          );
          const [ownerAddr, pausedState] = await Promise.all([
            platformContract.owner(),
            platformContract.paused(),
          ]);
          isOwner = ownerAddr.toLowerCase() === account.toLowerCase();
          paused = Boolean(pausedState);
        } catch (e) {
          console.warn("CrowdfundingPlatform недоступний:", e);
        }
      }

      setState((prev) => ({
        ...prev,
        account,
        accounts: knownAccounts ?? (prev.accounts.includes(account) ? prev.accounts : [account]),
        chainId: currentChainId,
        ethBalance: Number(ethBal).toFixed(4),
        crtBalance: Number(crtBal).toFixed(2),
        isRegisteredCreator: isRegistered,
        isVerifiedCreator: isVerified,
        isVerifier,
        isPlatformOwner: isOwner,
        isPaused: paused,
        error: null,
      }));
    } catch (err: any) {
      console.error("Помилка оновлення даних акаунта:", err);
    }
  }, []);

  const requestAccountPermissions = useCallback(async () => {
    const ethereum = typeof window !== "undefined" ? (window as any).ethereum : null;
    if (!ethereum) return null;

    await ethereum.request({
      method: "wallet_requestPermissions",
      params: [{ eth_accounts: {} }],
    });

    const provider = new BrowserProvider(ethereum);
    const accounts: string[] = await provider.send("eth_accounts", []);
    if (accounts.length > 0) {
      await refreshAccountData(accounts[0], provider, accounts);
      return { provider, account: accounts[0] };
    }
    return null;
  }, [refreshAccountData]);

  const selectAccount = useCallback(
    async (targetAccount: string) => {
      const provider = getProvider();
      if (!provider) return;
      await refreshAccountData(targetAccount, provider, state.accounts);
    },
    [getProvider, refreshAccountData, state.accounts]
  );

  const connectWallet = async () => {
    const provider = getProvider();
    if (!provider) {
      setState((prev) => ({
        ...prev,
        error: "Розширення MetaMask не виявлено! Будь ласка, встановіть MetaMask.",
      }));
      return;
    }

    try {
      setState((prev) => ({ ...prev, isConnecting: true, error: null }));
      const accounts: string[] = await provider.send("eth_requestAccounts", []);
      const network = await provider.getNetwork();
      const currentChainId = Number(network.chainId);

      setState((prev) => ({ ...prev, chainId: currentChainId, isConnecting: false }));

      if (accounts.length > 0) {
        await refreshAccountData(accounts[0], provider, accounts);
      }
    } catch (err: any) {
      setState((prev) => ({
        ...prev,
        isConnecting: false,
        error: err.message || "Користувач відхилив запит підключення гаманця",
      }));
    }
  };

  const getAuthorizedSigner = useCallback(async (): Promise<{
    provider: BrowserProvider;
    signer: JsonRpcSigner;
    account: string;
  }> => {
    const ethereum = typeof window !== "undefined" ? (window as any).ethereum : null;
    if (!ethereum) {
      throw new Error("MetaMask не знайдено у браузері.");
    }

    let provider = new BrowserProvider(ethereum);
    let accounts: string[] = await provider.send("eth_requestAccounts", []);

    if (!accounts || accounts.length === 0) {
      await requestAccountPermissions();
      provider = new BrowserProvider(ethereum);
      accounts = await provider.send("eth_accounts", []);
    }

    if (!accounts || accounts.length === 0) {
      throw new Error("Не обрано жодного акаунта в MetaMask.");
    }

    const preferred =
      state.account &&
      accounts.find((a) => a.toLowerCase() === state.account!.toLowerCase());
    const activeAccount = preferred || accounts[0];
    const signer = await provider.getSigner(activeAccount);
    return { provider, signer, account: activeAccount };
  }, [requestAccountPermissions, state.account]);

  const runWithAuthorizationRetry = useCallback(
    async <T,>(action: (ctx: { provider: BrowserProvider; signer: JsonRpcSigner; account: string }) => Promise<T>): Promise<T> => {
      try {
        const ctx = await getAuthorizedSigner();
        return await action(ctx);
      } catch (err: any) {
        if (isUnauthorizedError(err)) {
          await requestAccountPermissions();
          const ctx = await getAuthorizedSigner();
          return await action(ctx);
        }
        throw err;
      }
    },
    [getAuthorizedSigner, requestAccountPermissions]
  );

  const switchNetworkToSepolia = async () => {
    const ethereum = typeof window !== "undefined" ? (window as any).ethereum : null;
    if (!ethereum) return;

    try {
      await ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0xaa36a7" }],
      });
    } catch (switchError: any) {
      const code = switchError?.code ?? switchError?.data?.originalError?.code;
      if (code === 4902) {
        await ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: "0xaa36a7",
              chainName: "Sepolia Test Network",
              nativeCurrency: { name: "Sepolia Ether", symbol: "SEP", decimals: 18 },
              rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
              blockExplorerUrls: ["https://sepolia.etherscan.io"],
            },
          ],
        });
      }
    }
  };

  const switchNetworkToLocalhost = async () => {
    const ethereum = typeof window !== "undefined" ? (window as any).ethereum : null;
    if (!ethereum) return;

    try {
      await ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x7a69" }],
      });
    } catch (switchError: any) {
      const code = switchError?.code ?? switchError?.data?.originalError?.code;
      if (code === 4902) {
        await ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: "0x7a69",
              chainName: "Hardhat Localhost (8545)",
              nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
              rpcUrls: ["http://127.0.0.1:8545"],
            },
          ],
        });
      }
    }
  };

  useEffect(() => {
    if (typeof window !== "undefined" && (window as any).ethereum) {
      const provider = getProvider();
      if (provider) {
        provider
          .send("eth_accounts", [])
          .then(async (accounts: string[]) => {
            const network = await provider.getNetwork();
            setState((prev) => ({ ...prev, chainId: Number(network.chainId) }));
            if (accounts.length > 0) {
              await refreshAccountData(accounts[0], provider, accounts);
            }
          })
          .catch(() => {});
      }

      const handleAccountsChanged = (accounts: string[]) => {
        const currentProvider = getProvider();
        if (accounts.length === 0) {
          setState((prev) => ({
            ...prev,
            account: null,
            accounts: [],
            isRegisteredCreator: false,
            isVerifiedCreator: false,
            isVerifier: false,
            isPlatformOwner: false,
          }));
        } else if (currentProvider) {
          refreshAccountData(accounts[0], currentProvider, accounts);
        }
      };

      const handleChainChanged = () => {
        window.location.reload();
      };

      (window as any).ethereum.on("accountsChanged", handleAccountsChanged);
      (window as any).ethereum.on("chainChanged", handleChainChanged);

      return () => {
        (window as any).ethereum.removeListener("accountsChanged", handleAccountsChanged);
        (window as any).ethereum.removeListener("chainChanged", handleChainChanged);
      };
    }
  }, [getProvider, refreshAccountData]);

  const decodeContractError = (err: any): string => {
    if (!err) return "Невідома помилка виконання";
    console.error("Contract error details:", err);

    if (err.code === "ACTION_REJECTED" || err.code === 4001) {
      return "Транзакцію відхилено користувачем у гаманці MetaMask.";
    }

    if (isUnauthorizedError(err)) {
      return "MetaMask не дав сайту дозвіл на підпис транзакцій для цієї мережі/акаунта. Натисніть «Дозволи MetaMask» справа зверху, оберіть потрібний акаунт і натисніть Connect.";
    }

    if (err?.revert?.name && ERROR_MESSAGES[err.revert.name]) {
      return ERROR_MESSAGES[err.revert.name];
    }

    const { hexCandidates, messages } = collectErrorSignals(err);
    const fullText = messages.join(" | ");

    for (const hex of hexCandidates) {
      try {
        const parsed = combinedErrorInterface.parseError(hex);
        if (parsed && ERROR_MESSAGES[parsed.name]) {
          return ERROR_MESSAGES[parsed.name];
        }
      } catch {
        // try next candidate
      }
    }

    for (const [errorName, localized] of Object.entries(ERROR_MESSAGES)) {
      if (fullText.includes(errorName)) {
        return localized;
      }
    }

    const lower = fullText.toLowerCase();
    if (lower.includes("user rejected") || lower.includes("user denied")) {
      return "Транзакцію відхилено користувачем у гаманці MetaMask.";
    }
    if (
      lower.includes("nonce too high") ||
      lower.includes("nonce too low") ||
      lower.includes("invalid nonce")
    ) {
      return "Помилка nonce у MetaMask (локальна мережа була перезапущена). Відкрийте MetaMask -> Settings -> Advanced -> Clear activity tab data і повторіть спробу.";
    }
    if (lower.includes("insufficient funds")) {
      return "Помилка: недостатньо ETH на балансі для виконання транзакції та оплати газу.";
    }
    if (
      lower.includes("failed to fetch") ||
      lower.includes("econnrefused") ||
      lower.includes("network error")
    ) {
      return "Помилка з'єднання з вузлом мережі. Перевірте, що локальна нода Hardhat запущена (npm run node).";
    }

    const meaningful = messages.find(
      (m) => m && !m.toLowerCase().includes("could not coalesce error") && m.length < 220
    );
    return meaningful || err.reason || err.shortMessage || "Помилка виконання транзакції.";
  };

  return {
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
  };
}
