import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { modelCheck, verifyConformance } from '../core/modelChecker';
import {
  createSyncCoordinatorLts,
  priorityToCode,
  type SyncFormalState,
} from '../specs/syncCoordinatorSpec';
import {
  INITIAL_SYNC_COORDINATOR_STATE,
  reduceSyncCoordinator,
  type SyncCoordinatorAction,
  type SyncCoordinatorState,
} from '../../sync/syncCoordinator';
import { useSyncCoordinator } from '../../sync/useSyncCoordinator';

function abstractState(s: SyncCoordinatorState): SyncFormalState {
  return {
    active: priorityToCode(s.active),
    pending: priorityToCode(s.pending),
    hasError: s.hasError,
  };
}

describe('Tier 1 Formal Verification: SyncCoordinator (BFS + Real Mounted Hook Conformance)', () => {
  const lts = createSyncCoordinatorLts();

  it('exhaustively model-checks 100% of reachable SyncCoordinator states and reachability goals', () => {
    const cert = modelCheck(lts);
    expect(cert.statesExplored).toBeGreaterThanOrEqual(8);
    expect(cert.reachedGoals).toContain('coalesced_user_over_silent');
    expect(cert.reachedGoals).toContain('error_state_reached');
  });

  it('verifies positive + negative guard conformance against pure reduceSyncCoordinator', async () => {
    const cert = modelCheck(lts);
    const conformance = await verifyConformance(lts, cert, {
      createImpl: () => ({ current: INITIAL_SYNC_COORDINATOR_STATE }),
      execute: (impl, action) => {
        impl.current = reduceSyncCoordinator(impl.current, action);
      },
      observe: (impl) => abstractState(impl.current),
    });

    expect(conformance.enabledStepsVerified).toBeGreaterThan(0);
    expect(conformance.disabledGuardsVerified).toBeGreaterThan(0);
    expect(conformance.distinctStatesCovered).toBe(cert.statesExplored);
  });

  it('verifies positive + negative guard conformance directly against REAL MOUNTED useSyncCoordinator React hook', async () => {
    const cert = modelCheck(lts);

    interface DeferredJob {
      resolve: () => void;
      reject: (err: Error) => void;
    }

    interface MountedHarness {
      hook: ReturnType<typeof renderHook<ReturnType<typeof useSyncCoordinator>, void>>;
      inFlight: DeferredJob | null;
      dataReloadCount: number;
      maxConcurrent: number;
      currentConcurrent: number;
    }

    const conformance = await verifyConformance<SyncFormalState, SyncCoordinatorAction, MountedHarness>(
      lts,
      cert,
      {
        createImpl: () => {
          const harness: MountedHarness = {
            hook: null as unknown as MountedHarness['hook'],
            inFlight: null,
            dataReloadCount: 0,
            maxConcurrent: 0,
            currentConcurrent: 0,
          };

          harness.hook = renderHook(() =>
            useSyncCoordinator({
              executeSync: () =>
                new Promise<void>((resolve, reject) => {
                  harness.currentConcurrent += 1;
                  harness.maxConcurrent = Math.max(
                    harness.maxConcurrent,
                    harness.currentConcurrent,
                  );
                  harness.inFlight = {
                    resolve: () => {
                      harness.currentConcurrent -= 1;
                      resolve();
                    },
                    reject: (err: Error) => {
                      harness.currentConcurrent -= 1;
                      reject(err);
                    },
                  };
                }),
              onDataChanged: () => {
                harness.dataReloadCount += 1;
              },
            }),
          );

          return harness;
        },
        destroyImpl: (harness) => {
          expect(harness.maxConcurrent).toBeLessThanOrEqual(1);
          harness.hook.unmount();
        },
        execute: async (harness, action) => {
          if (action === 'trigger_silent') {
            act(() => {
              harness.hook.result.current.triggerSync('silent');
            });
          } else if (action === 'trigger_user') {
            act(() => {
              harness.hook.result.current.triggerSync('user');
            });
          } else if (action === 'cancel') {
            act(() => {
              harness.hook.result.current.cancelSync();
            });
            harness.inFlight = null;
          } else if (action === 'finish_ok') {
            const job = harness.inFlight;
            if (job) {
              harness.inFlight = null;
              const reloadsBefore = harness.dataReloadCount;
              await act(async () => {
                job.resolve();
                await Promise.resolve();
                await Promise.resolve();
              });
              expect(harness.dataReloadCount).toBeGreaterThan(reloadsBefore);
            }
          } else if (action === 'finish_err') {
            const job = harness.inFlight;
            if (job) {
              harness.inFlight = null;
              const reloadsBefore = harness.dataReloadCount;
              await act(async () => {
                job.reject(new Error('Simulated phase-2 failure'));
                await Promise.resolve();
                await Promise.resolve();
              });
              // Guaranteed `finally` UI reload even on error
              expect(harness.dataReloadCount).toBeGreaterThan(reloadsBefore);
            }
          }
        },
        observe: (harness) => abstractState(harness.hook.result.current.state),
      },
    );

    expect(conformance.distinctStatesCovered).toBe(cert.statesExplored);
    expect(conformance.disabledGuardsVerified).toBeGreaterThan(0);
  });
});
