import type { OwnerCallQuietHours, OwnerCallSettings } from "@openbot/contracts/ipc";
import { createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import { Checkbox } from "../../checkbox";
import { Input } from "../../form";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "../../item";
import { SearchSelect } from "../../select";
import { SwitchField } from "../../switch";
import { useText } from "../../text";

export interface OwnerCallSettingsAgent {
  id: string;
  name: string;
}

export interface OwnerCallSettingsPanelProps {
  settings: OwnerCallSettings | null;
  loadError: string | null;
  agents: readonly OwnerCallSettingsAgent[];
  disabled: boolean;
  menuMount?: HTMLElement | undefined;
  onChange: (next: OwnerCallSettings) => void;
  onTestRing: () => void;
}

const DEFAULT_QUIET_START = "22:00";
const DEFAULT_QUIET_END = "07:00";

export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function timeZones(chosen: string): string[] {
  const known = Intl.supportedValuesOf("timeZone");
  return known.includes(chosen) ? known : [chosen, ...known];
}

export function OwnerCallSettingsPanel(props: OwnerCallSettingsPanelProps) {
  const { t } = useText();
  const agentFieldId = createUniqueId();

  const change = (patch: Partial<OwnerCallSettings>) => {
    const current = props.settings;
    if (current) props.onChange({ ...current, ...patch });
  };
  const changeQuiet = (patch: Partial<OwnerCallQuietHours>) => {
    const quiet = props.settings?.quietHours;
    if (quiet) change({ quietHours: { ...quiet, ...patch } });
  };
  const toggleAgent = (agentId: string, allowed: boolean) => {
    const current = props.settings?.agentIds ?? [];
    change({ agentIds: allowed ? [...current, agentId] : current.filter((id) => id !== agentId) });
  };

  return (
    <Show
      when={props.settings}
      fallback={
        <Show when={props.loadError}>
          {(error) => (
            <p class="owner-call-settings-error" role="alert">
              {error()}
            </p>
          )}
        </Show>
      }
    >
      {(settings) => (
        <ItemGroup class="settings-modal-card owner-call-settings">
          <SwitchField
            data-settings-row="server.settings.calls.allow"
            checked={settings().enabled}
            disabled={props.disabled}
            onChange={(checked) => change({ enabled: checked })}
            label={t("server.settings.calls.allow")}
            description={t("server.settings.calls.allowDescription")}
          />
          <Show when={settings().enabled}>
            <Item class="owner-call-settings-agents">
              <ItemContent>
                <ItemTitle id={`${agentFieldId}-title`}>{t("server.settings.calls.agents")}</ItemTitle>
                <Show
                  when={props.agents.length > 0}
                  fallback={<ItemDescription>{t("server.settings.calls.agentsEmpty")}</ItemDescription>}
                >
                  <ul class="owner-call-settings-agent-list" aria-labelledby={`${agentFieldId}-title`}>
                    <For each={props.agents}>
                      {(agent) => (
                        <li>
                          <label class="owner-call-settings-agent" for={`${agentFieldId}-${agent.id}`}>
                            <Checkbox
                              id={`${agentFieldId}-${agent.id}`}
                              checked={settings().agentIds.includes(agent.id)}
                              disabled={props.disabled}
                              onChange={(event) => toggleAgent(agent.id, event.currentTarget.checked)}
                            />
                            <span>{agent.name}</span>
                          </label>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </ItemContent>
            </Item>
            <SwitchField
              data-settings-row="server.settings.calls.quietHours"
              checked={settings().quietHours !== null}
              disabled={props.disabled}
              onChange={(checked) =>
                change({
                  quietHours: checked
                    ? { start: DEFAULT_QUIET_START, end: DEFAULT_QUIET_END, timeZone: deviceTimeZone() }
                    : null,
                })
              }
              label={t("server.settings.calls.quietHours")}
              description={t("server.settings.calls.quietHoursDescription")}
            />
            <Show when={settings().quietHours}>
              {(quiet) => (
                <Item class="owner-call-settings-quiet">
                  <ItemContent class="owner-call-settings-quiet-fields">
                    <label class="owner-call-settings-time">
                      <span>{t("server.settings.calls.quietStart")}</span>
                      <Input
                        type="time"
                        size="sm"
                        value={quiet().start}
                        disabled={props.disabled}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (value) changeQuiet({ start: value });
                        }}
                      />
                    </label>
                    <label class="owner-call-settings-time">
                      <span>{t("server.settings.calls.quietEnd")}</span>
                      <Input
                        type="time"
                        size="sm"
                        value={quiet().end}
                        disabled={props.disabled}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (value) changeQuiet({ end: value });
                        }}
                      />
                    </label>
                  </ItemContent>
                  <ItemActions>
                    <SearchSelect<string>
                      class="settings-modal-select settings-modal-link-select"
                      options={timeZones(quiet().timeZone)}
                      value={quiet().timeZone}
                      label={(zone) => zone.replaceAll("_", " ")}
                      disabled={props.disabled}
                      placement="bottom-end"
                      mount={props.menuMount}
                      size="sm"
                      aria-label={t("server.settings.calls.timeZone")}
                      onChange={(zone) => {
                        if (zone) changeQuiet({ timeZone: zone });
                      }}
                    />
                  </ItemActions>
                </Item>
              )}
            </Show>
          </Show>
          <Item data-settings-row="server.settings.calls.test">
            <ItemContent>
              <ItemTitle>{t("server.settings.calls.test")}</ItemTitle>
              <ItemDescription>{t("server.settings.calls.testDescription")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={props.disabled}
                onClick={() => props.onTestRing()}
              >
                {t("server.settings.calls.testAction")}
              </Button>
            </ItemActions>
          </Item>
        </ItemGroup>
      )}
    </Show>
  );
}
