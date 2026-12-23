/**
 * useFreighter – React hook for interacting with the Freighter Stellar wallet.
 *
 * Provides:
 *  - Connection state (isConnected, publicKey)
 *  - Network detection (isOnCorrectNetwork)
 *  - signPayload() for signing canonical request payload objects
 *  - connect() / disconnect() lifecycle
 *  - Error state for disconnection / wrong network
 */

import { useState, useEffect, useCallback, useRef } from "react";

declare global {
  interface Window {
    freighter?: {
      isConnected: () => Promise<{ isConnected: boolean }>;
      getPublicKey: () => Promise<string>;
      signMessage: (
        message: string,
        opts?: { networkPassphrase?: string }
      ) => Promise<{ signature: string }>;
      getNetwork: () => Promise<{
        network: string;
        networkPassphrase: string;
      }>;
      setNetwork: (network: string, opts?: { networkPassphrase?: string }) => Promise<void>;
    };
  }
}

export const STELLAR_NETWORK_PASSPHRASE =
  import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE ??
  "Test SDF Network ; September 2015";

export const STELLAR_NETWORK =
  import.meta.env.VITE_STELLAR_NETWORK ?? "TESTNET";

export type FreighterErrorCode =
  | "NO_FREIGHTER"
  | "NOT_CONNECTED"
  | "WRONG_NETWORK"
  | "ACCOUNT_CHANGED"
  | "USER_REJECTED"
  | "SIGNING_FAILED";

export interface FreighterError {
  code: FreighterErrorCode;
  message: string;
}

export interface FreighterState {
  isConnected: boolean;
  publicKey: string | null;
  isOnCorrectNetwork: boolean;
  error: FreighterError | null;
  connecting: boolean;
}

export interface FreighterActions {
  connect: () => Promise<void>;
  disconnect: () => void;
  signPayload: (payload: Record<string, unknown>) => Promise<{ signature: string; publicKey: string }>;
}

function freighterError(code: FreighterErrorCode, message: string): FreighterError & Error {
  return Object.assign(new Error(message), { code });
}

function isFreighterInstalled(): boolean {
  return typeof window !== "undefined" && !!window.freighter;
}

async function ensureConnected(): Promise<string> {
  if (!isFreighterInstalled()) {
    throw freighterError("NO_FREIGHTER", "Freighter wallet is not installed. Please install the Freighter browser extension.");
  }

  const { isConnected } = await window.freighter!.isConnected();
  if (!isConnected) {
    throw freighterError("NOT_CONNECTED", "Freighter wallet is not connected. Please unlock Freighter and allow this site.");
  }

  const publicKey = await window.freighter!.getPublicKey();
  return publicKey;
}

async function checkNetwork(): Promise<boolean> {
  if (!isFreighterInstalled()) return false;

  try {
    const { networkPassphrase } = await window.freighter!.getNetwork();
    return networkPassphrase === STELLAR_NETWORK_PASSPHRASE;
  } catch {
    return false;
  }
}

export function useFreighter(): FreighterState & FreighterActions {
  const [isConnected, setIsConnected] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [isOnCorrectNetwork, setIsOnCorrectNetwork] = useState(false);
  const [error, setError] = useState<FreighterError | null>(null);
  const [connecting, setConnecting] = useState(false);
  const mountedRef = useRef(true);

  // Check initial state on mount
  useEffect(() => {
    mountedRef.current = true;

    async function init() {
      if (!isFreighterInstalled()) {
        if (mountedRef.current) {
          setError(freighterError("NO_FREIGHTER", "Freighter wallet is not installed."));
        }
        return;
      }

      try {
        const { isConnected: connected } = await window.freighter!.isConnected();
        if (!mountedRef.current) return;

        setIsConnected(connected);

        if (connected) {
          const pk = await window.freighter!.getPublicKey();
          if (mountedRef.current) {
            setPublicKey(pk);
          }

          const correct = await checkNetwork();
          if (mountedRef.current) {
            setIsOnCorrectNetwork(correct);
            if (!correct) {
              setError(
                freighterError(
                  "WRONG_NETWORK",
                  `Wrong network. Please switch to ${STELLAR_NETWORK} in Freighter.`
                )
              );
            } else {
              setError(null);
            }
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          console.warn("[useFreighter] Initialisation error:", err);
        }
      }
    }

    void init();

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);

    try {
      if (!isFreighterInstalled()) {
        throw freighterError("NO_FREIGHTER", "Freighter wallet is not installed. Please install the Freighter browser extension.");
      }

      // Request access – this will prompt the user if needed
      const pk = await ensureConnected();
      if (!mountedRef.current) return;

      setPublicKey(pk);
      setIsConnected(true);

      const correct = await checkNetwork();
      if (mountedRef.current) {
        setIsOnCorrectNetwork(correct);
        if (!correct) {
          setError(
            freighterError(
              "WRONG_NETWORK",
              `Wrong network. Please switch to ${STELLAR_NETWORK} in Freighter.`
            )
          );
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        const fErr = err as FreighterError;
        setError(fErr);
        setIsConnected(false);
        setPublicKey(null);
      }
    } finally {
      if (mountedRef.current) {
        setConnecting(false);
      }
    }
  }, []);

  const disconnect = useCallback(() => {
    setIsConnected(false);
    setPublicKey(null);
    setIsOnCorrectNetwork(false);
    setError(null);
  }, []);

  const signPayload = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!isFreighterInstalled()) {
        const err = freighterError("NO_FREIGHTER", "Freighter wallet is not installed.");
        if (mountedRef.current) setError(err);
        throw err;
      }

      if (!isConnected || !publicKey) {
        const err = freighterError("NOT_CONNECTED", "Freighter wallet is not connected.");
        if (mountedRef.current) setError(err);
        throw err;
      }

      if (!isOnCorrectNetwork) {
        const err = freighterError(
          "WRONG_NETWORK",
          `Wrong network. Please switch to ${STELLAR_NETWORK} in Freighter.`
        );
        if (mountedRef.current) setError(err);
        throw err;
      }

      // Re-verify live Freighter connection, network, and active signer right before signing
      // so account or network switches in the extension cannot silently sign with stale state.
      const { isConnected: liveConnected } = await window.freighter!.isConnected();
      if (!liveConnected) {
        const err = freighterError("NOT_CONNECTED", "Freighter wallet is not connected.");
        if (mountedRef.current) {
          setIsConnected(false);
          setPublicKey(null);
          setIsOnCorrectNetwork(false);
          setError(err);
        }
        throw err;
      }

      const correctNetwork = await checkNetwork();
      if (!correctNetwork) {
        const err = freighterError(
          "WRONG_NETWORK",
          `Wrong network. Please switch to ${STELLAR_NETWORK} in Freighter.`
        );
        if (mountedRef.current) {
          setIsOnCorrectNetwork(false);
          setError(err);
        }
        throw err;
      }

      const livePublicKey = await window.freighter!.getPublicKey();
      if (!livePublicKey) {
        const err = freighterError("NOT_CONNECTED", "Freighter wallet is not connected.");
        if (mountedRef.current) {
          setIsConnected(false);
          setPublicKey(null);
          setError(err);
        }
        throw err;
      }

      if (livePublicKey !== publicKey) {
        const err = freighterError(
          "ACCOUNT_CHANGED",
          "Freighter account changed before signing. Please review and try again."
        );
        if (mountedRef.current) {
          setPublicKey(livePublicKey);
          setError(err);
        }
        throw err;
      }

      if (mountedRef.current) {
        setError(null);
      }

      try {
        // Create the canonical payload string: JSON.stringify({ bountyId, action, timestamp })
        const payloadStr = JSON.stringify(payload);

        // Sign with Freighter
        const { signature } = await window.freighter!.signMessage(payloadStr, {
          networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
        });

        return { signature, publicKey: livePublicKey };
      } catch (err: unknown) {
        const errObj = err as { code?: number; message?: string } | null;
        const msg = errObj?.message ?? "";
        if (
          errObj?.code === 4 ||
          msg.toLowerCase().includes("reject") ||
          msg.toLowerCase().includes("cancel")
        ) {
          const fErr = freighterError("USER_REJECTED", "Signing was rejected in Freighter.");
          if (mountedRef.current) setError(fErr);
          throw fErr;
        }
        const fErr = freighterError(
          "SIGNING_FAILED",
          msg || "Failed to sign payload with Freighter."
        );
        if (mountedRef.current) setError(fErr);
        throw fErr;
      }
    },
    [isConnected, publicKey, isOnCorrectNetwork]
  );

  return {
    isConnected,
    publicKey,
    isOnCorrectNetwork,
    error,
    connecting,
    connect,
    disconnect,
    signPayload,
  };
}
