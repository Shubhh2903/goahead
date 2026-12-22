import type { RoutineCalendar, RoutineCalendarInput, RoutineCalendarOwner } from "@openbot/contracts/ipc";

export const UPCOMING_ROUTINES_MS = 24 * 3_600_000;

export interface UpcomingRoutine {
  routineId: string;
  owner: RoutineCalendarOwner;
  title: string;
  at: string;
}

export function upcomingRoutinesRange(now: Date): RoutineCalendarInput {
  return { from: now.toISOString(), to: new Date(now.getTime() + UPCOMING_ROUTINES_MS).toISOString() };
}

export function upcomingRoutines(calendar: RoutineCalendar, now: Date): UpcomingRoutine[] {
  const from = now.getTime();
  const next = new Map<string, number>();
  for (const run of calendar.runs) {
    const at = Date.parse(run.at);
    if (run.status !== "scheduled" || at < from || at >= from + UPCOMING_ROUTINES_MS) continue;
    next.set(run.routineId, Math.min(at, next.get(run.routineId) ?? at));
  }
  return calendar.routines
    .flatMap((routine) => {
      const at = next.get(routine.id);
      if (!routine.active || at === undefined) return [];
      return [{ routineId: routine.id, owner: routine.owner, title: routine.name, at: new Date(at).toISOString() }];
    })
    .sort((left, right) => left.at.localeCompare(right.at) || left.routineId.localeCompare(right.routineId));
}
