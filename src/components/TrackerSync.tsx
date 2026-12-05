'use client';

import { useEffect } from 'react';
import { useTrackerStore, type DayState } from '@/lib/state';
import {
  clearTrackerAction,
  saveDaysAction,
  saveStateAction,
} from '@/app/actions/tracker';

/**
 * Subscribes to Zustand store changes and persists them through server
 * actions, which take the user from the session (never from the browser).
 * Store initialization happens in the parent (TrackerClient) so selectors
 * are populated on first render — this only handles writes.
 */
export function TrackerSync() {
  useEffect(() => {
    let labelTimer: ReturnType<typeof setTimeout> | null = null;

    const unsubscribe = useTrackerStore.subscribe((state, prev) => {
      // Day-level diffs.
      const dayChanges: DayState[] = [];
      for (let i = 0; i < state.days.length; i++) {
        const next = state.days[i];
        const before = prev.days[i];
        if (!dayEquals(next, before)) dayChanges.push(next);
      }

      // Heuristic: if more than 10 days changed at once, treat it as a bulk replace.
      const fullReplace = dayChanges.length > 10;

      if (fullReplace) {
        const allEmpty = state.days.every(
          (d) => !d.completed && !d.fruits && !d.veggies && !d.fiberSpice && !d.other,
        );
        if (allEmpty) {
          void clearTrackerAction({
            otherLabel: state.otherLabel,
            fiberSpiceEnabled: state.fiberSpiceEnabled,
          });
        } else {
          void saveDaysAction(state.days);
        }
      } else if (dayChanges.length > 0) {
        void saveDaysAction(dayChanges);
      }

      // Reward + fiberSpiceEnabled state changes — write immediately.
      const stateChanged =
        state.rewardUnlocked !== prev.rewardUnlocked ||
        state.rewardClaimedAt !== prev.rewardClaimedAt ||
        state.rewardDismissed !== prev.rewardDismissed ||
        state.fiberSpiceEnabled !== prev.fiberSpiceEnabled;

      if (stateChanged) {
        void saveStateAction({
          otherLabel: state.otherLabel,
          fiberSpiceEnabled: state.fiberSpiceEnabled,
          rewardUnlocked: state.rewardUnlocked,
          rewardClaimedAt: state.rewardClaimedAt,
          rewardDismissed: state.rewardDismissed,
        });
      }

      // otherLabel changes — debounce so we don't write on every keystroke.
      if (state.otherLabel !== prev.otherLabel) {
        if (labelTimer) clearTimeout(labelTimer);
        labelTimer = setTimeout(() => {
          void saveStateAction({
            otherLabel: state.otherLabel,
            fiberSpiceEnabled: state.fiberSpiceEnabled,
            rewardUnlocked: state.rewardUnlocked,
            rewardClaimedAt: state.rewardClaimedAt,
            rewardDismissed: state.rewardDismissed,
          });
        }, 600);
      }
    });

    return () => {
      unsubscribe();
      if (labelTimer) clearTimeout(labelTimer);
    };
  }, []);

  return null;
}

function dayEquals(a: DayState, b: DayState) {
  return (
    a.dayNumber === b.dayNumber &&
    a.fruits === b.fruits &&
    a.veggies === b.veggies &&
    a.fiberSpice === b.fiberSpice &&
    a.other === b.other &&
    a.completed === b.completed &&
    a.completedAt === b.completedAt
  );
}
