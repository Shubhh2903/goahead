import type { OwnerCallSettings } from "@openbot/contracts/ipc";
import {
  type OwnerCallSettingsAgent,
  OwnerCallSettingsPanel,
} from "@openbot/ui/features/settings/OwnerCallSettingsPanel";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, untrack } from "solid-js";
import { ringOwnerCallTest } from "../owner-calls/owner-call-test-rings";
import type { OwnerCallSettingsCalls } from "../owner-calls/owner-calls-port";

export interface ServerCallsOptions {
  calls: OwnerCallSettingsCalls;
  agents: (serverId: string) => Promise<readonly OwnerCallSettingsAgent[]>;
}

export function ServerCallsPanel(
  props: ServerCallsOptions & {
    serverId: string;
    disabled: boolean;
    menuMount: HTMLElement | undefined;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage } = useText();
  const [settings, setSettings] = createSignal<OwnerCallSettings | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [agents, setAgents] = createSignal<readonly OwnerCallSettingsAgent[]>([]);
  let generation = 0;

  createEffect(
    () => props.serverId,
    (serverId) => {
      const current = ++generation;
      setSettings(null);
      setLoadError(null);
      const options = untrack(() => ({ calls: props.calls, agents: props.agents }));
      Promise.all([options.calls.get(serverId), options.agents(serverId)]).then(
        ([next, list]) => {
          if (current !== generation) return;
          setAgents(list.map((agent) => ({ id: agent.id, name: agent.name })));
          setSettings(next);
        },
        (error: unknown) => {
          if (current === generation) setLoadError(errorMessage(error, t("server.settings.calls.loadFailed")));
        },
      );
    },
  );

  function change(next: OwnerCallSettings): void {
    const serverId = props.serverId;
    const request = ++generation;
    void props.run("owner-calls", async () => {
      const saved = await props.calls.set(serverId, next);
      if (request === generation) setSettings(saved);
    });
  }

  function testRing(): void {
    const serverId = props.serverId;
    void props.run("owner-calls-test", async () => {
      ringOwnerCallTest(serverId, await props.calls.testRing(serverId));
    });
  }

  return (
    <OwnerCallSettingsPanel
      settings={settings()}
      loadError={loadError()}
      agents={agents()}
      disabled={props.disabled}
      menuMount={props.menuMount}
      onChange={change}
      onTestRing={testRing}
    />
  );
}
