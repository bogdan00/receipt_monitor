/**
 * Centralized, Compile-Time `never`-Exhaustive Status Classifiers.
 *
 * All UI views and sync/forecast logic MUST classify `SyncStatus` and
 * `DepletionUrgency` exclusively through these helpers (enforced by
 * `src/__tests__/repoInvariants.test.ts`).
 */

import type { DepletionUrgency, SyncStatus } from '../types/models';

function assertNever<T>(_value: never, fallback: T): T {
  return fallback;
}

export interface SyncStatusBadge {
  label: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  needsAttention: boolean;
}

/**
 * Exhaustively classifies persisted `SyncStatus` for UI display.
 * Treats stranded `'syncing'` checkpoints when `!isActivelyRunning` as interrupted
 * so killed mobile tabs never display a false "Synced" or permanently spinning badge.
 */
export function classifySyncStatus(
  status: SyncStatus | undefined,
  isActivelyRunning: boolean,
): SyncStatusBadge {
  const resolved: SyncStatus = status ?? 'idle';
  switch (resolved) {
    case 'idle':
      return { label: 'Ready to sync', tone: 'neutral', needsAttention: false };
    case 'syncing':
      return isActivelyRunning
        ? { label: 'Syncing…', tone: 'info', needsAttention: false }
        : { label: 'Interrupted — retry sync', tone: 'warning', needsAttention: true };
    case 'synced':
      return { label: 'Up to date', tone: 'success', needsAttention: false };
    case 'partial_error':
      return { label: 'Partial sync — retry needed', tone: 'warning', needsAttention: true };
    case 'error':
      return { label: 'Sync failed', tone: 'danger', needsAttention: true };
    default:
      return assertNever(resolved, {
        label: 'Ready to sync',
        tone: 'neutral',
        needsAttention: false,
      });
  }
}

/**
 * Exhaustively determines whether a persisted SyncStatus requires startup recovery.
 */
export function isTransientSyncStatus(status: SyncStatus | undefined): boolean {
  const resolved: SyncStatus = status ?? 'idle';
  switch (resolved) {
    case 'syncing':
      return true;
    case 'idle':
    case 'synced':
    case 'partial_error':
    case 'error':
      return false;
    default:
      return assertNever(resolved, false);
  }
}

export interface UrgencyMeta {
  label: string;
  shortLabel: string;
  tone: 'danger' | 'warning' | 'info' | 'success' | 'neutral';
  sortRank: number;
  isActionable: boolean;
}

/**
 * Exhaustively classifies `DepletionUrgency` into display metadata and sort order.
 */
export function classifyDepletionUrgency(
  urgency: DepletionUrgency | undefined,
): UrgencyMeta {
  const resolved: DepletionUrgency = urgency ?? 'insufficient_data';
  switch (resolved) {
    case 'overdue':
      return {
        label: 'Likely Out / Overdue',
        shortLabel: 'Out now',
        tone: 'danger',
        sortRank: 0,
        isActionable: true,
      };
    case 'out_soon':
      return {
        label: 'Running Out Soon',
        shortLabel: 'Out soon',
        tone: 'warning',
        sortRank: 1,
        isActionable: true,
      };
    case 'running_low':
      return {
        label: 'Running Low',
        shortLabel: 'Low',
        tone: 'info',
        sortRank: 2,
        isActionable: true,
      };
    case 'stocked':
      return {
        label: 'Stocked',
        shortLabel: 'Stocked',
        tone: 'success',
        sortRank: 3,
        isActionable: false,
      };
    case 'insufficient_data':
      return {
        label: 'Learning Pattern',
        shortLabel: 'Learning',
        tone: 'neutral',
        sortRank: 4,
        isActionable: false,
      };
    case 'inactive':
      return {
        label: 'Inactive / Seasonal',
        shortLabel: 'Inactive',
        tone: 'neutral',
        sortRank: 5,
        isActionable: false,
      };
    default:
      return assertNever(resolved, {
        label: 'Learning Pattern',
        shortLabel: 'Learning',
        tone: 'neutral',
        sortRank: 4,
        isActionable: false,
      });
  }
}

/**
 * Exhaustively determines whether a staple belongs on the active Shopping List
 * given its urgency and days remaining vs. the user's shopping horizon.
 */
export function isDueForShoppingList(
  urgency: DepletionUrgency | undefined,
  daysRemaining: number | null,
  horizonDays: number,
): boolean {
  const resolved: DepletionUrgency = urgency ?? 'insufficient_data';
  switch (resolved) {
    case 'overdue':
    case 'out_soon':
      return true;
    case 'running_low':
    case 'stocked':
      return daysRemaining !== null && daysRemaining <= horizonDays;
    case 'inactive':
    case 'insufficient_data':
      return false;
    default:
      return assertNever(resolved, false);
  }
}

/**
 * Exhaustively determines whether a staple is currently in the dormant/seasonal inactive tier.
 */
export function isInactiveUrgency(urgency: DepletionUrgency | undefined): boolean {
  const resolved: DepletionUrgency = urgency ?? 'insufficient_data';
  switch (resolved) {
    case 'inactive':
      return true;
    case 'overdue':
    case 'out_soon':
    case 'running_low':
    case 'stocked':
    case 'insufficient_data':
      return false;
    default:
      return assertNever(resolved, false);
  }
}

/**
 * Exhaustively determines whether ties within an urgency group should sort by
 * daysRemaining descending (i.e. overdue days ascending: 0d, 1d, 2d…).
 */
export function isOverdueSortedAscending(urgency: DepletionUrgency | undefined): boolean {
  const resolved: DepletionUrgency = urgency ?? 'insufficient_data';
  switch (resolved) {
    case 'overdue':
    case 'inactive':
      return true;
    case 'out_soon':
    case 'running_low':
    case 'stocked':
    case 'insufficient_data':
      return false;
    default:
      return assertNever(resolved, false);
  }
}
