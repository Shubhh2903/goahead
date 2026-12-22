import { createSignal } from "solid-js";

const MISSION_START_STORAGE_KEY = "openbot:open-mission-control-at-start";

let unsavedPreference: boolean | undefined;

function readMissionStart(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return window.localStorage.getItem(MISSION_START_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

const [missionStart, setMissionStartSignal] = createSignal(readMissionStart());

function readStorageIntoSignal(event: StorageEvent): void {
  if (event.key !== null && event.key !== MISSION_START_STORAGE_KEY) return;
  setMissionStartSignal(readMissionStart());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoSignal);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoSignal);
  });
}

export function useMissionStart(): () => boolean {
  return missionStart;
}

export function setMissionStart(open: boolean): void {
  try {
    window.localStorage.setItem(MISSION_START_STORAGE_KEY, String(open));
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = open;
  }
  setMissionStartSignal(open);
}
