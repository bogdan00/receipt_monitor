/**
 * Real Mounted React Control-Plane Hook for Serialized Coalescing Receipt Sync.
 *
 * Enforces:
 * - Zero overlapping sync jobs (strictly serialized via synchronous `stateRef`).
 * - Incoming triggers while busy coalesce without dropping follow-up syncs.
 * - Guaranteed `finally` UI refresh (`onDataChanged`) on phase-split failures so
 *   Phase-1 persisted receipts appear immediately in place.
 * - Directly verified by Tier 1 positive + negative `verifyConformance` in
 *   `src/formal/__tests__/syncCoordinator.modelCheck.test.tsx`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  INITIAL_SYNC_COORDINATOR_STATE,
  isCoordinatorBusy,
  reduceSyncCoordinator,
  type SyncCoordinatorAction,
  type SyncCoordinatorState,
  type SyncPriority,
} from './syncCoordinator';

export interface SyncRunContext {
  priority: Exclude<SyncPriority, 'none'>;
  epoch: number;
  signal: AbortSignal;
}

export interface UseSyncCoordinatorOptions {
  /** Executes a single sync run (may persist multi-batch checkpoints to DB). */
  executeSync: (ctx: SyncRunContext) => Promise<void>;
  /** Always called in `finally` after every run (even on phase-2 error) to reload UI state. */
  onDataChanged: () => Promise<void> | void;
}

export interface SyncCoordinatorHandle {
  state: SyncCoordinatorState;
  isBusy: boolean;
  lastErrorMessage: string | null;
  triggerSync: (priority: Exclude<SyncPriority, 'none'>) => void;
  cancelSync: () => void;
}

export function useSyncCoordinator(
  options: UseSyncCoordinatorOptions,
): SyncCoordinatorHandle {
  const [state, setState] = useState<SyncCoordinatorState>(
    INITIAL_SYNC_COORDINATOR_STATE,
  );
  const [lastErrorMessage, setLastErrorMessage] = useState<string | null>(null);

  // Synchronous mirrors prevent stale closures across rapid double-taps & async boundaries
  const stateRef = useRef<SyncCoordinatorState>(INITIAL_SYNC_COORDINATOR_STATE);
  const abortRef = useRef<AbortController | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const commit = useCallback((action: SyncCoordinatorAction): SyncCoordinatorState => {
    const next = reduceSyncCoordinator(stateRef.current, action);
    stateRef.current = next;
    setState(next);
    return next;
  }, []);

  const launchActiveJob = useCallback(
    (priority: Exclude<SyncPriority, 'none'>, myEpoch: number) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      void (async () => {
        let failed: unknown = null;
        try {
          await optionsRef.current.executeSync({
            priority,
            epoch: myEpoch,
            signal: controller.signal,
          });
        } catch (err) {
          failed = err;
        } finally {
          // Always refresh UI from IndexedDB even if phase 2 failed after phase 1 wrote
          try {
            await optionsRef.current.onDataChanged();
          } catch {
            // Ignore reload errors so coordinator state machine still settles
          }

          // Stale-epoch guard: if cancelled/superseded, do not mutate newer state
          if (stateRef.current.epoch !== myEpoch) {
            return;
          }

          if (failed) {
            const msg = failed instanceof Error ? failed.message : String(failed);
            setLastErrorMessage(msg);
            const next = commit('finish_err');
            if (next.active !== 'none') {
              launchActiveJob(next.active, next.epoch);
            }
          } else {
            setLastErrorMessage(null);
            const next = commit('finish_ok');
            if (next.active !== 'none') {
              launchActiveJob(next.active, next.epoch);
            }
          }
        }
      })();
    },
    [commit],
  );

  const triggerSync = useCallback(
    (priority: Exclude<SyncPriority, 'none'>) => {
      const wasBusy = isCoordinatorBusy(stateRef.current);
      const next = commit(priority === 'user' ? 'trigger_user' : 'trigger_silent');
      if (!wasBusy && next.active !== 'none') {
        if (priority === 'user') setLastErrorMessage(null);
        launchActiveJob(next.active, next.epoch);
      }
    },
    [commit, launchActiveJob],
  );

  const cancelSync = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    commit('cancel');
  }, [commit]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  return {
    state,
    isBusy: isCoordinatorBusy(state),
    lastErrorMessage,
    triggerSync,
    cancelSync,
  };
}
