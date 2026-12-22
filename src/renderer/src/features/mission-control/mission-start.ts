import { createEffect, onSettled, untrack } from "solid-js";
import { useMissionStart } from "../../mission-start-preference";

export type MissionStartStep = "wait" | "open" | "skip";

let startUsed = false;

function freshNavigation(): boolean {
  const [entry] = window.performance.getEntriesByType("navigation");
  return !(entry instanceof PerformanceNavigationTiming) || entry.type === "navigate";
}

export function createMissionStart(options: {
  allowed: boolean;
  step: () => MissionStartStep;
  open: () => void;
}): void {
  if (startUsed || !options.allowed || !untrack(useMissionStart()) || !freshNavigation()) {
    startUsed = true;
    return;
  }
  const finish = () => {
    startUsed = true;
  };
  onSettled(() => {
    window.addEventListener("pointerdown", finish, { capture: true, once: true });
    window.addEventListener("keydown", finish, { capture: true, once: true });
    return () => {
      window.removeEventListener("pointerdown", finish, { capture: true });
      window.removeEventListener("keydown", finish, { capture: true });
    };
  });
  createEffect(options.step, (step) => {
    if (step === "wait" || startUsed) return;
    finish();
    if (step === "open") options.open();
  });
}
