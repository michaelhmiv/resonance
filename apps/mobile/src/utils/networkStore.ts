/**
 * Reactive network / airplane-mode store backed by `expo-network`.
 * Resets dismissal automatically whenever transitioning from online -> offline.
 */

import { AppState } from 'react-native';
import * as Network from 'expo-network';
import { create } from 'zustand';

interface NetworkStoreState {
  isConnected: boolean;
  isInternetReachable: boolean | null;
  isOffline: boolean;
  dismissedOfflineEpisode: boolean;
  initialized: boolean;

  refresh: () => Promise<void>;
  startListening: () => () => void;
  dismissForCurrentEpisode: () => void;
}

function computeIsOffline(
  isConnected: boolean | undefined,
  isInternetReachable: boolean | null | undefined
): boolean {
  if (isConnected === false) return true;
  if (isInternetReachable === false) return true;
  return false;
}

export const useNetworkStore = create<NetworkStoreState>((set, get) => ({
  isConnected: true,
  isInternetReachable: true,
  isOffline: false,
  dismissedOfflineEpisode: false,
  initialized: false,

  async refresh() {
    try {
      const state = await Network.getNetworkStateAsync();
      const connected = state.isConnected !== false;
      const reachable =
        typeof state.isInternetReachable === 'boolean'
          ? state.isInternetReachable
          : null;
      const nextOffline = computeIsOffline(connected, reachable);
      const prevOffline = get().isOffline;
      set({
        isConnected: connected,
        isInternetReachable: reachable,
        isOffline: nextOffline,
        dismissedOfflineEpisode:
          nextOffline && !prevOffline ? false : nextOffline ? get().dismissedOfflineEpisode : false,
        initialized: true,
      });
    } catch {
      set({ initialized: true });
    }
  },

  startListening() {
    void get().refresh();

    let netSub: { remove: () => void } | null = null;
    try {
      netSub = Network.addNetworkStateListener((state) => {
        const connected = state.isConnected !== false;
        const reachable =
          typeof state.isInternetReachable === 'boolean'
            ? state.isInternetReachable
            : null;
        const nextOffline = computeIsOffline(connected, reachable);
        const prevOffline = get().isOffline;
        set({
          isConnected: connected,
          isInternetReachable: reachable,
          isOffline: nextOffline,
          dismissedOfflineEpisode:
            nextOffline && !prevOffline
              ? false
              : nextOffline
                ? get().dismissedOfflineEpisode
                : false,
          initialized: true,
        });
      });
    } catch {
      // Fallback relies on AppState resume refresh
    }

    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void get().refresh();
      }
    });

    return () => {
      netSub?.remove();
      appSub.remove();
    };
  },

  dismissForCurrentEpisode() {
    set({ dismissedOfflineEpisode: true });
  },
}));
