import { useEffect, useRef, useState } from "react";
import { DeploymentConfig } from "../types";
import { shortHex } from "../errors";

interface Props {
  account: string | null;
  walletMode: "metamask" | "local" | null;
  chainId: number | null;
  expectedChainId: number;
  roles: string[];
  isRestricted: boolean;
  deployment: DeploymentConfig | null;
  onConnectMetaMask: () => void;
  onConnectLocalRole: (address: string) => void;
  onSwitchNetwork: () => void;
  onDisconnect: () => void;
}

export function WalletBar({
  account,
  walletMode,
  chainId,
  expectedChainId,
  roles,
  isRestricted,
  deployment,
  onConnectMetaMask,
  onConnectLocalRole,
  onSwitchNetwork,
  onDisconnect,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  const wrongNetwork = chainId !== null && chainId !== expectedChainId;
  const primaryRole = roles[0] || "Гаманець";

  const localRoles = deployment
    ? [
        { label: "Працівник", address: deployment.accounts.employee },
        { label: "Власник ресурсу", address: deployment.accounts.resourceOwner },
        { label: "Адмін безпеки", address: deployment.accounts.admin },
      ]
    : [];

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <span className="brand-mark">AA</span>
          <h1 className="brand-title">Adaptive Access</h1>
        </div>

        <div className="topbar-actions">
          {!deployment && (
            <span className="pill pill-danger">
              <span className="pill-dot" />
              RPC офлайн
            </span>
          )}

          {isRestricted && (
            <span className="pill pill-danger">
              <span className="pill-dot" />
              Карантин
            </span>
          )}

          {account && wrongNetwork && (
            <button className="btn btn-sm btn-danger-ghost" onClick={onSwitchNetwork}>
              Перемкнути мережу ({expectedChainId})
            </button>
          )}

          {account && !wrongNetwork && (
            <span className="pill pill-ok">
              <span className="pill-dot" />
              Chain {chainId}
            </span>
          )}

          <div className="account-menu-wrap" ref={menuRef}>
            {account ? (
              <button className="account-trigger" onClick={() => setMenuOpen((v) => !v)}>
                <span
                  className="pill-dot"
                  style={{ background: isRestricted ? "var(--danger)" : "var(--success)" }}
                />
                <span>{primaryRole}</span>
                <span className="mono text-[12px] text-[#71717a]">{shortHex(account, 6, 4)}</span>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className={`text-[#71717a] transition-transform ${menuOpen ? "rotate-180" : ""}`}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            ) : (
              <button className="btn btn-primary" onClick={() => setMenuOpen((v) => !v)}>
                Підключити гаманець
              </button>
            )}

            {menuOpen && (
              <div className="account-dropdown">
                <div className="account-dropdown-label">Гаманець</div>
                <button
                  className={`account-option ${walletMode === "metamask" ? "active" : ""}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onConnectMetaMask();
                  }}
                >
                  <span>MetaMask</span>
                  <span className="text-[11px] text-[#71717a]">Браузер</span>
                </button>

                {localRoles.length > 0 && (
                  <>
                    <div className="account-divider" />
                    <div className="account-dropdown-label">Ролі Hardhat</div>
                    {localRoles.map((r) => {
                      const isCurrent = account?.toLowerCase() === r.address.toLowerCase();
                      return (
                        <button
                          key={r.address}
                          className={`account-option ${isCurrent ? "active" : ""}`}
                          onClick={() => {
                            setMenuOpen(false);
                            onConnectLocalRole(r.address);
                          }}
                        >
                          <span>{r.label}</span>
                          <span className="mono text-[11px] text-[#71717a]">{shortHex(r.address, 6, 4)}</span>
                        </button>
                      );
                    })}
                  </>
                )}

                {account && (
                  <>
                    <div className="account-divider" />
                    <button
                      className="account-option text-[#b91c1c]"
                      onClick={() => {
                        setMenuOpen(false);
                        onDisconnect();
                      }}
                    >
                      Відключити
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
