import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  hexToString,
  http,
  keccak256,
  stringToBytes,
  type Address,
  type Hex,
  type WalletClient,
} from 'viem';
import {
  ACM_ABI,
  ARM_ABI,
  AUDIT_ABI,
  RECOMMENDATION_NAMES,
  REQUEST_STATUS_NAMES,
} from './abi';
import { api } from './api';
import { formatError, shortHex } from './errors';
import {
  AppConfig,
  DecisionRecord,
  FeatureVector,
  OnChainIncident,
  OnChainRequest,
  RegisteredModelItem,
  ResourceItem,
} from './types';
import { WalletBar } from './components/WalletBar';
import { EmployeePanel } from './components/EmployeePanel';
import { OwnerPanel } from './components/OwnerPanel';
import { SecurityAdminPanel } from './components/SecurityAdminPanel';
import { AuditPanel } from './components/AuditPanel';
import { IntegrityPanel } from './components/IntegrityPanel';
import { MonitorPanel } from './components/MonitorPanel';

declare global {
  interface Window {
    ethereum?: {
      request: (args: {
        method: string;
        params?: unknown[];
      }) => Promise<unknown>;
      on?: (event: string, cb: (...args: unknown[]) => void) => void;
      removeListener?: (
        event: string,
        cb: (...args: unknown[]) => void
      ) => void;
    };
  }
}

type TabKey =
  | 'employee'
  | 'owner'
  | 'admin'
  | 'audit'
  | 'integrity'
  | 'monitor';

interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  title: string;
  text: string;
  txHash?: string;
}

function decodeBytes32(hexVal: Hex): string {
  return hexToString(hexVal, { size: 32 }).replace(/\u0000+$/g, '');
}

export function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [walletClient, setWalletClient] = useState<WalletClient | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [walletMode, setWalletMode] = useState<'metamask' | 'local' | null>(
    null
  );
  const [chainId, setChainId] = useState<number | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [isRestricted, setIsRestricted] = useState(false);
  const [isOwnerRole, setIsOwnerRole] = useState(false);
  const [isSecAdminRole, setIsSecAdminRole] = useState(false);

  const [activeTab, setActiveTab] = useState<TabKey>('employee');
  const [selectedDecisionId, setSelectedDecisionId] = useState<number | null>(
    null
  );
  const [requests, setRequests] = useState<OnChainRequest[]>([]);
  const [incidents, setIncidents] = useState<OnChainIncident[]>([]);
  const [registeredModels, setRegisteredModels] = useState<
    RegisteredModelItem[]
  >([]);
  const [decisionsMap, setDecisionsMap] = useState<
    Record<number, DecisionRecord>
  >({});
  const [accessMap, setAccessMap] = useState<
    Record<string, { active: boolean; expiresAt: number }>
  >({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);

  const expectedChainId = config?.deployment?.chainId || 31337;

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastItem['kind'], title: string, text: string, txHash?: string) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [
        ...prev.slice(-2),
        { id, kind, title, text, txHash },
      ]);
      const ttl = kind === 'error' ? 7500 : 4500;
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    []
  );

  const getPublicClient = useCallback(
    (rpcOverride?: string) => {
      const url = rpcOverride || config?.rpc_url || 'http://127.0.0.1:8545';
      return createPublicClient({ transport: http(url) });
    },
    [config]
  );

  const refreshData = useCallback(async () => {
    try {
      const cfg = await api.getConfig();
      setConfig(cfg);
      if (!cfg.deployment) return;

      const publicClient = createPublicClient({
        transport: http(cfg.rpc_url || 'http://127.0.0.1:8545'),
      });
      const acmAddr = getAddress(cfg.deployment.contracts.accessControlManager);
      const armAddr = getAddress(cfg.deployment.contracts.accessRequestManager);
      const auditAddr = getAddress(
        cfg.deployment.contracts.auditAndRestrictionOracle
      );

      const reqCount = Number(
        await publicClient.readContract({
          address: armAddr,
          abi: ARM_ABI,
          functionName: 'requestCount',
        })
      );
      const reqs: OnChainRequest[] = [];
      for (let i = reqCount; i >= 1; i--) {
        const r = await publicClient.readContract({
          address: armAddr,
          abi: ARM_ABI,
          functionName: 'getRequest',
          args: [BigInt(i)],
        });
        reqs.push({
          requestId: i,
          applicant: r.applicant,
          durationSeconds: Number(r.durationSeconds),
          status: REQUEST_STATUS_NAMES[Number(r.status)] || 'NONE',
          recommendation:
            RECOMMENDATION_NAMES[Number(r.recommendation)] || 'NONE',
          confidenceScore: Number(r.confidenceScore),
          createdAt: Number(r.createdAt),
          deadline: Number(r.deadline),
          resourceId: r.resourceId,
          modelVersion: r.modelVersion,
          inputDataHash: r.inputDataHash,
          reasonHash: r.reasonHash,
        });
      }
      setRequests(reqs);

      const incCount = Number(
        await publicClient.readContract({
          address: auditAddr,
          abi: AUDIT_ABI,
          functionName: 'incidentCount',
        })
      );
      const incs: OnChainIncident[] = [];
      for (let i = incCount; i >= 1; i--) {
        const inc = await publicClient.readContract({
          address: auditAddr,
          abi: AUDIT_ABI,
          functionName: 'getIncident',
          args: [BigInt(i)],
        });
        incs.push({
          incidentId: i,
          user: inc.user,
          timestamp: Number(inc.timestamp),
          anomalyScore: Number(inc.anomalyScore),
          reasonCode: Number(inc.reasonCode),
          resolved: Boolean(inc.resolved),
          modelVersion: inc.modelVersion,
          inputDataHash: inc.inputDataHash,
        });
      }
      setIncidents(incs);

      const modelsList: RegisteredModelItem[] = [];
      const armHistory = await publicClient.readContract({
        address: armAddr,
        abi: ARM_ABI,
        functionName: 'getModelVersionHistory',
      });
      for (const h of armHistory) {
        const info = await publicClient.readContract({
          address: armAddr,
          abi: ARM_ABI,
          functionName: 'getModelVersion',
          args: [h],
        });
        modelsList.push({
          contract: 'AccessRequestManager',
          modelVersion: h,
          modelType: decodeBytes32(info.modelType),
          registeredAt: Number(info.registeredAt),
          active: Boolean(info.active),
        });
      }
      const auditHistory = await publicClient.readContract({
        address: auditAddr,
        abi: AUDIT_ABI,
        functionName: 'getModelVersionHistory',
      });
      for (const h of auditHistory) {
        const info = await publicClient.readContract({
          address: auditAddr,
          abi: AUDIT_ABI,
          functionName: 'getModelVersion',
          args: [h],
        });
        modelsList.push({
          contract: 'AuditAndRestrictionOracle',
          modelVersion: h,
          modelType: decodeBytes32(info.modelType),
          registeredAt: Number(info.registeredAt),
          active: Boolean(info.active),
        });
      }
      setRegisteredModels(modelsList);

      const decResp = await api.getDecisions();
      const map: Record<number, DecisionRecord> = {};
      for (const d of decResp.decisions) {
        map[d.request_id] = d;
      }
      setDecisionsMap(map);

      if (account) {
        const secRole = await publicClient.readContract({
          address: acmAddr,
          abi: ACM_ABI,
          functionName: 'SECURITY_ADMIN_ROLE',
        });
        const hasSec = Boolean(
          await publicClient.readContract({
            address: acmAddr,
            abi: ACM_ABI,
            functionName: 'hasRole',
            args: [secRole, account],
          })
        );
        const restricted = Boolean(
          await publicClient.readContract({
            address: acmAddr,
            abi: ACM_ABI,
            functionName: 'isRestricted',
            args: [account],
          })
        );
        let ownsAny = false;
        const permMap: Record<string, { active: boolean; expiresAt: number }> =
          {};

        for (const res of cfg.resources) {
          const resId = res.resource_id as Hex;
          const ownerAddr = String(
            await publicClient.readContract({
              address: acmAddr,
              abi: ACM_ABI,
              functionName: 'getResourceOwner',
              args: [resId],
            })
          );
          if (ownerAddr.toLowerCase() === account.toLowerCase()) {
            ownsAny = true;
          }
          const active = Boolean(
            await publicClient.readContract({
              address: acmAddr,
              abi: ACM_ABI,
              functionName: 'checkAccess',
              args: [account, resId],
            })
          );
          const perm = await publicClient.readContract({
            address: acmAddr,
            abi: ACM_ABI,
            functionName: 'getPermission',
            args: [account, resId],
          });
          permMap[res.resource_id.toLowerCase()] = {
            active,
            expiresAt: Number(perm[1]),
          };
        }

        const detectedRoles: string[] = [];
        if (hasSec) detectedRoles.push('Адмін безпеки');
        if (ownsAny) detectedRoles.push('Власник ресурсу');
        if (detectedRoles.length === 0) detectedRoles.push('Працівник');

        setRoles(detectedRoles);
        setIsRestricted(restricted);
        setIsOwnerRole(ownsAny);
        setIsSecAdminRole(hasSec);
        setAccessMap(permMap);
      }
    } catch {
      return;
    }
  }, [account]);

  useEffect(() => {
    refreshData();
    const timer = setInterval(refreshData, 4000);
    return () => clearInterval(timer);
  }, [refreshData]);

  useEffect(() => {
    if (walletMode !== 'metamask' || !window.ethereum?.on) return;
    const handleAccountsChanged = (accounts: unknown) => {
      const list = Array.isArray(accounts) ? accounts : [];
      if (list.length === 0) {
        setWalletClient(null);
        setAccount(null);
        setWalletMode(null);
        setChainId(null);
        setRoles([]);
        setIsRestricted(false);
        setIsOwnerRole(false);
        setIsSecAdminRole(false);
      } else {
        setAccount(getAddress(String(list[0])));
      }
    };
    const handleChainChanged = (hexChainId: unknown) => {
      const parsed = Number.parseInt(String(hexChainId), 16);
      if (Number.isFinite(parsed)) {
        setChainId(parsed);
      }
    };
    window.ethereum.on('accountsChanged', handleAccountsChanged);
    window.ethereum.on('chainChanged', handleChainChanged);
    return () => {
      window.ethereum?.removeListener?.(
        'accountsChanged',
        handleAccountsChanged
      );
      window.ethereum?.removeListener?.('chainChanged', handleChainChanged);
    };
  }, [walletMode]);

  const connectMetaMask = async () => {
    if (!window.ethereum) {
      pushToast(
        'error',
        'MetaMask не знайдено',
        'Встановіть розширення або оберіть роль Hardhat у меню.'
      );
      return;
    }
    try {
      const client = createWalletClient({ transport: custom(window.ethereum) });
      const [addr] = await client.requestAddresses();
      const netId = await client.getChainId();
      setWalletClient(client);
      setAccount(getAddress(addr));
      setChainId(netId);
      setWalletMode('metamask');
      pushToast('success', 'Гаманець підключено', shortHex(addr, 8, 6));
    } catch (err) {
      pushToast('error', 'Помилка підключення', formatError(err));
    }
  };

  const connectLocalRole = async (address: string) => {
    try {
      const rpc = config?.rpc_url || 'http://127.0.0.1:8545';
      const checksum = getAddress(address);
      const client = createWalletClient({
        account: checksum,
        transport: http(rpc),
      });
      const netId = await getPublicClient(rpc).getChainId();
      setWalletClient(client);
      setAccount(checksum);
      setChainId(netId);
      setWalletMode('local');
      pushToast('info', 'Роль перемкнено', shortHex(checksum, 8, 6));
    } catch (err) {
      pushToast('error', 'Помилка RPC', formatError(err));
    }
  };

  const switchNetwork = async () => {
    if (!window.ethereum) return;
    const hexChain = '0x' + expectedChainId.toString(16);
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChain }],
      });
      await connectMetaMask();
    } catch {
      try {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: hexChain,
              chainName: 'Hardhat Localhost',
              rpcUrls: [config?.rpc_url || 'http://127.0.0.1:8545'],
              nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
            },
          ],
        });
        await connectMetaMask();
      } catch (err) {
        pushToast('error', 'Не вдалося змінити мережу', formatError(err));
      }
    }
  };

  const disconnect = () => {
    setWalletClient(null);
    setAccount(null);
    setWalletMode(null);
    setChainId(null);
    setRoles([]);
    setIsRestricted(false);
    setIsOwnerRole(false);
    setIsSecAdminRole(false);
  };

  const ensureWalletReady = () => {
    if (!walletClient || !account) {
      throw new Error('Спочатку підключіть гаманець.');
    }
    if (!config?.deployment) {
      throw new Error('Блокчейн-вузол офлайн або контракти не задеплоєні.');
    }
    if (chainId !== expectedChainId) {
      throw new Error(
        `Невірна мережа (${chainId}). Перемкніться на ${expectedChainId}.`
      );
    }
    return {
      walletClient,
      account,
      deployment: config.deployment,
      publicClient: getPublicClient(),
    };
  };

  const handleSubmitRequest = async (
    resource: ResourceItem,
    durationDays: number,
    presetKey: string
  ) => {
    setBusyAction('submit');
    try {
      const {
        walletClient: wc,
        account: addr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const preset = config?.risk_presets[presetKey];
      const features: FeatureVector = {
        ...resource.default_features,
        ...(preset?.overrides || {}),
      };

      await api.registerProfile(addr, resource.resource_id, features);
      const durationSec = BigInt(
        Math.max(1, Math.min(30, durationDays)) * 86400
      );
      const txHash = await wc.writeContract({
        chain: null,
        account: addr,
        address: getAddress(deployment.contracts.accessRequestManager),
        abi: ARM_ABI,
        functionName: 'submitRequest',
        args: [resource.resource_id as Hex, durationSec],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        'Запит подано',
        'Оракул сформує ML-оцінку за кілька секунд.',
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Запит відхилено', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelRequest = async (requestId: number) => {
    setBusyAction(`cancel-${requestId}`);
    try {
      const {
        walletClient: wc,
        account: addr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const txHash = await wc.writeContract({
        chain: null,
        account: addr,
        address: getAddress(deployment.contracts.accessRequestManager),
        abi: ARM_ABI,
        functionName: 'cancelRequest',
        args: [BigInt(requestId)],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        `Запит #${requestId} скасовано`,
        'Статус оновлено в блокчейні.',
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка скасування', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveRequest = async (requestId: number) => {
    setBusyAction(`approve-${requestId}`);
    try {
      const {
        walletClient: wc,
        account: addr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const txHash = await wc.writeContract({
        chain: null,
        account: addr,
        address: getAddress(deployment.contracts.accessRequestManager),
        abi: ARM_ABI,
        functionName: 'approveRequest',
        args: [BigInt(requestId)],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        `Запит #${requestId} схвалено`,
        'Права доступу активовано.',
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка схвалення', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectRequest = async (requestId: number, reason: string) => {
    setBusyAction(`reject-${requestId}`);
    try {
      const {
        walletClient: wc,
        account: addr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const txHash = await wc.writeContract({
        chain: null,
        account: addr,
        address: getAddress(deployment.contracts.accessRequestManager),
        abi: ARM_ABI,
        functionName: 'rejectRequest',
        args: [
          BigInt(requestId),
          keccak256(stringToBytes(reason || 'REJECTED')),
        ],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        `Запит #${requestId} відхилено`,
        'Рішення записано в блокчейн.',
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка відхилення', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendTelemetry = async (anomalous: boolean) => {
    setBusyAction(anomalous ? 'tel-anom' : 'tel-norm');
    try {
      if (!account) throw new Error('Підключіть гаманець.');
      const res = await api.checkTelemetry({
        user_address: account,
        hour: anomalous ? 3.0 : 14.0,
        requests_per_hour: anomalous ? 145 : 16,
        unique_resources: anomalous ? 34 : 3,
        failed_ratio: anomalous ? 0.72 : 0.02,
        is_new_device: anomalous ? 1 : 0,
        trigger_onchain: true,
      });
      if (res.onchain_error) {
        pushToast('error', 'Помилка карантину', res.onchain_error);
      } else if (res.is_anomaly) {
        pushToast(
          'error',
          'Виявлено аномалію',
          `Оцінка ${(res.anomaly_score_bps / 100).toFixed(1)}%. Акаунт у карантині (інцидент #${res.incident_id}).`,
          res.tx_hash || undefined
        );
      } else {
        pushToast(
          'success',
          'Сесія в нормі',
          `Оцінка аномалії: ${(res.anomaly_score_bps / 100).toFixed(1)}%.`
        );
      }
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка перевірки', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnrestrictWithTotp = async (
    incidentId: number,
    userAddress: string,
    code: string
  ) => {
    setBusyAction(`totp-${incidentId}`);
    try {
      const {
        walletClient: wc,
        account: adminAddr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const proof = await api.verifyTotp({
        code,
        incident_id: incidentId,
        user_address: userAddress,
        admin_address: adminAddr,
      });
      const txHash = await wc.writeContract({
        chain: null,
        account: adminAddr,
        address: getAddress(deployment.contracts.auditAndRestrictionOracle),
        abi: AUDIT_ABI,
        functionName: 'unrestrictWithTOTP',
        args: [
          BigInt(incidentId),
          getAddress(userAddress),
          BigInt(proof.totp_timestamp),
          proof.signature as Hex,
        ],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        'Карантин знято',
        `Інцидент #${incidentId} закрито через 2FA.`,
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка 2FA', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevokeAccess = async (
    userAddress: string,
    resourceId: string
  ) => {
    setBusyAction('revoke');
    try {
      const {
        walletClient: wc,
        account: addr,
        deployment,
        publicClient,
      } = ensureWalletReady();
      const txHash = await wc.writeContract({
        chain: null,
        account: addr,
        address: getAddress(deployment.contracts.accessControlManager),
        abi: ACM_ABI,
        functionName: 'revokeAccess',
        args: [getAddress(userAddress), resourceId as Hex],
      });
      await publicClient.waitForTransactionReceipt({ hash: txHash });
      pushToast(
        'success',
        'Доступ відкликано',
        shortHex(userAddress, 8, 6),
        txHash
      );
      await refreshData();
    } catch (err) {
      pushToast('error', 'Помилка відкликання', formatError(err));
    } finally {
      setBusyAction(null);
    }
  };

  const pendingReviewCount = requests.filter(
    (r) => r.status === 'PENDING' || r.status === 'RECOMMENDED'
  ).length;
  const openIncidentsCount = incidents.filter((i) => !i.resolved).length;

  return (
    <div className="min-h-screen flex flex-col">
      <WalletBar
        account={account}
        walletMode={walletMode}
        chainId={chainId}
        expectedChainId={expectedChainId}
        roles={roles}
        isRestricted={isRestricted}
        deployment={config?.deployment || null}
        onConnectMetaMask={connectMetaMask}
        onConnectLocalRole={connectLocalRole}
        onSwitchNetwork={switchNetwork}
        onDisconnect={disconnect}
      />

      <main className="container">
        <nav className="tabs">
          <button
            className={activeTab === 'employee' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('employee')}
          >
            Доступ
          </button>
          <button
            className={activeTab === 'owner' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('owner')}
          >
            Погодження
            {pendingReviewCount > 0 && (
              <span className="tab-count">{pendingReviewCount}</span>
            )}
          </button>
          <button
            className={activeTab === 'admin' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('admin')}
          >
            Безпека
            {openIncidentsCount > 0 && (
              <span className="tab-count">{openIncidentsCount}</span>
            )}
          </button>
          <button
            className={activeTab === 'audit' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('audit')}
          >
            Аудит
          </button>
          <button
            className={activeTab === 'integrity' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('integrity')}
          >
            Цілісність
          </button>
          <button
            className={activeTab === 'monitor' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('monitor')}
          >
            Моніторинг
          </button>
        </nav>

        {activeTab === 'employee' && (
          <EmployeePanel
            account={account}
            resources={config?.resources || []}
            riskPresets={config?.risk_presets || {}}
            requests={requests}
            accessMap={accessMap}
            isRestricted={isRestricted}
            busyAction={busyAction}
            onSubmitRequest={handleSubmitRequest}
            onCancelRequest={handleCancelRequest}
            onSendTelemetry={handleSendTelemetry}
            onSelectDecision={(reqId) => {
              setSelectedDecisionId(reqId);
              setActiveTab('audit');
            }}
          />
        )}

        {activeTab === 'owner' && (
          <OwnerPanel
            account={account}
            isResourceOwner={isOwnerRole}
            resources={config?.resources || []}
            requests={requests}
            decisionsMap={decisionsMap}
            busyAction={busyAction}
            onApprove={handleApproveRequest}
            onReject={handleRejectRequest}
          />
        )}

        {activeTab === 'admin' && (
          <SecurityAdminPanel
            account={account}
            isSecurityAdmin={isSecAdminRole}
            incidents={incidents}
            resources={config?.resources || []}
            defaultEmployeeAddress={config?.deployment?.accounts.employee || ''}
            busyAction={busyAction}
            onUnrestrictWithTotp={handleUnrestrictWithTotp}
            onRevokeAccess={handleRevokeAccess}
          />
        )}

        {activeTab === 'audit' && (
          <AuditPanel
            requests={requests}
            incidents={incidents}
            registeredModels={registeredModels}
            decisionsMap={decisionsMap}
            resources={config?.resources || []}
            initialSelectedId={selectedDecisionId}
          />
        )}

        {activeTab === 'integrity' && (
          <IntegrityPanel requests={requests} incidents={incidents} />
        )}

        {activeTab === 'monitor' && <MonitorPanel />}
      </main>

      {toasts.length > 0 && (
        <div className="toast-stack">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              <span
                className="pill-dot mt-1.5"
                style={{
                  background:
                    t.kind === 'success'
                      ? 'var(--success)'
                      : t.kind === 'error'
                        ? 'var(--danger)'
                        : 'var(--accent)',
                }}
              />
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-[13px] text-[#18181b]">
                  {t.title}
                </div>
                <div className="text-[12.5px] text-[#52525b] mt-0.5">
                  {t.text}
                </div>
                {t.txHash && (
                  <div
                    className="mono text-[11px] text-[#71717a] mt-1 truncate"
                    title={t.txHash}
                  >
                    tx: {shortHex(t.txHash, 10, 8)}
                  </div>
                )}
              </div>
              <button
                className="border-0 bg-transparent text-[#71717a] hover:text-[#18181b] cursor-pointer text-base leading-none px-1"
                onClick={() => dismissToast(t.id)}
                aria-label="Закрити"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
