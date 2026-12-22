import { createEffect, untrack } from "solid-js";
import type { MissionPlace } from "./mission-view";

export interface MissionRowHandles {
  isHeld: (key: string) => boolean;
  button: (key: string, element: HTMLElement) => void;
  focus: (key: string) => void;
  hover: (key: string | null) => void;
}

export interface MissionRowsOptions {
  keys: () => readonly string[];
  layout: () => unknown;
  place: () => MissionPlace | null | undefined;
  onPlaceChange: (place: MissionPlace) => void;
}

export function createMissionRows(options: MissionRowsOptions) {
  const buttons = new Map<string, HTMLElement>();
  let scroller: HTMLElement | undefined;
  let focused: { key: string; index: number } | null = null;
  let hovered: string | null = null;
  let returning = untrack(options.place) ?? null;

  const connected = (key: string) => {
    const button = buttons.get(key);
    return button?.isConnected ? button : undefined;
  };
  const notePlace = () => {
    if (returning) return;
    options.onPlaceChange({ key: "", index: 0, ...focused, scroll: scroller?.scrollTop ?? 0 });
  };
  const focusNear = (key: string, index: number, keys: readonly string[]) => {
    const target = connected(key) ?? connected(keys[Math.min(index, keys.length - 1)] ?? "") ?? scroller;
    target?.focus({ preventScroll: true });
  };
  const isHeld = (key: string) =>
    key === hovered || (key === focused?.key && connected(key) === document.activeElement);
  const heldTop = () => {
    const key = hovered ?? (isHeld(focused?.key ?? "") ? focused?.key : undefined);
    const button = key === undefined ? undefined : connected(key);
    return button && { button, top: button.getBoundingClientRect().top };
  };
  const focusIsFree = () => {
    const active = document.activeElement;
    return active === null || active === document.body || active instanceof HTMLHeadingElement;
  };

  createEffect(
    () => {
      options.layout();
      return { keys: options.keys(), before: untrack(heldTop) };
    },
    ({ keys, before }) => {
      for (const [key, button] of buttons) if (!button.isConnected) buttons.delete(key);
      if (before?.button.isConnected && scroller)
        scroller.scrollTop += before.button.getBoundingClientRect().top - before.top;
      if (returning && keys.length > 0) {
        const { key, index, scroll } = returning;
        returning = null;
        if (scroller) scroller.scrollTop = scroll;
        if (focusIsFree()) focusNear(key, index, keys);
        return;
      }
      if (!focused || connected(focused.key)) return;
      const last = focused;
      focused = null;
      if (document.activeElement === null || document.activeElement === document.body)
        focusNear(last.key, last.index, keys);
    },
  );

  const handles: MissionRowHandles = {
    isHeld,
    button: (key, element) => {
      buttons.set(key, element);
    },
    focus: (key) => {
      focused = { key, index: Math.max(0, untrack(options.keys).indexOf(key)) };
      returning = null;
      notePlace();
    },
    hover: (key) => {
      hovered = key;
    },
  };

  return {
    handles,
    scroller: (element: HTMLElement) => {
      scroller = element;
    },
    onScroll: notePlace,
  };
}
