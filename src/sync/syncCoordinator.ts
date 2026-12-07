/**
 * Pure Serialized Coalescing Sync Coordinator State Machine (ADR-04).
 *
 * Guarantees:
 * - At most 1 active network sync job at any instant (`active !== 'none'`).
 * - Incoming triggers while busy coalesce into a single `pending` slot.
 * - Explicit user triggers (`'user'`) strictly dominate silent background triggers (`'silent'`).
 * - Completing (ok or error) cleanly promotes any pending slot without dropping triggers.
 *
 * Formally verified in Tier 1 BFS + real mounted hook conformance AND Tier 2 Z3 induction
 * via `src/formal/specs/syncCoordinatorSpec.ts`.
 */

export type SyncPriority = 'none' | 'silent' | 'user';

export interface SyncCoordinatorState {
  /** Priority of the currently running job ('none' when idle) */
  active: SyncPriority;
  /** Priority of the single coalesced follow-up job ('none' when nothing queued) */
  pending: SyncPriority;
  /** Whether the last completed job finished with an error (cleared on new user start or success) */
  hasError: boolean;
  /** Monotonic generation counter for stale-async cancellation */
  epoch: number;
}

export type SyncCoordinatorAction =
  | 'trigger_silent'
  | 'trigger_user'
  | 'finish_ok'
  | 'finish_err'
  | 'cancel';

export const INITIAL_SYNC_COORDINATOR_STATE: SyncCoordinatorState = {
  active: 'none',
  pending: 'none',
  hasError: false,
  epoch: 0,
};

function mergePriority(a: SyncPriority, b: SyncPriority): SyncPriority {
  if (a === 'user' || b === 'user') return 'user';
  if (a === 'silent' || b === 'silent') return 'silent';
  return 'none';
}

export function isCoordinatorBusy(state: SyncCoordinatorState): boolean {
  return state.active !== 'none';
}

/**
 * Pure deterministic reducer for the serialized coalescing sync coordinator.
 */
export function reduceSyncCoordinator(
  state: SyncCoordinatorState,
  action: SyncCoordinatorAction,
): SyncCoordinatorState {
  switch (action) {
    case 'trigger_silent': {
      if (state.active === 'none') {
        return {
          active: 'silent',
          pending: 'none',
          hasError: state.hasError,
          epoch: state.epoch + 1,
        };
      }
      return {
        ...state,
        pending: mergePriority(state.pending, 'silent'),
      };
    }

    case 'trigger_user': {
      if (state.active === 'none') {
        return {
          active: 'user',
          pending: 'none',
          hasError: false,
          epoch: state.epoch + 1,
        };
      }
      return {
        ...state,
        pending: mergePriority(state.pending, 'user'),
      };
    }

    case 'finish_ok': {
      if (state.active === 'none') return state;
      if (state.pending !== 'none') {
        return {
          active: state.pending,
          pending: 'none',
          hasError: false,
          epoch: state.epoch + 1,
        };
      }
      return {
        active: 'none',
        pending: 'none',
        hasError: false,
        epoch: state.epoch,
      };
    }

    case 'finish_err': {
      if (state.active === 'none') return state;
      if (state.pending !== 'none') {
        return {
          active: state.pending,
          pending: 'none',
          hasError: true,
          epoch: state.epoch + 1,
        };
      }
      return {
        active: 'none',
        pending: 'none',
        hasError: true,
        epoch: state.epoch,
      };
    }

    case 'cancel': {
      if (state.active === 'none' && state.pending === 'none') return state;
      return {
        active: 'none',
        pending: 'none',
        hasError: state.hasError,
        epoch: state.epoch + 1,
      };
    }
  }
}
