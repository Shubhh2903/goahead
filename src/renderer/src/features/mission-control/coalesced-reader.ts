const REFRESH_DELAY_MS = 250;

export interface CoalescedReader {
  schedule(): void;
  refresh(): void;
  close(): void;
}

export function createCoalescedReader(options: {
  read: (isCurrent: () => boolean) => Promise<void>;
  failed: () => void;
}): CoalescedReader {
  let closed = false;
  let running = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isCurrent = () => !closed;

  const run = async () => {
    if (running) return;
    running = true;
    while (!closed && dirty) {
      dirty = false;
      try {
        await options.read(isCurrent);
      } catch {
        if (!closed) options.failed();
      }
    }
    running = false;
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = undefined;
    if (closed) return;
    dirty = true;
    void run();
  };
  return {
    refresh,
    schedule() {
      if (closed || timer !== undefined) return;
      timer = setTimeout(refresh, REFRESH_DELAY_MS);
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
