import { connectorEnabled } from "@openbot/contracts/disabled-connectors";
import { META_ADS_MCP_URL } from "@openbot/contracts/mcp-sign-in-return";
import { OUTLOOK_CALENDAR_SLUG, OUTLOOK_MAIL_SLUG, outlookMcpKind } from "@openbot/contracts/outlook-mcp";

export function connectorUrlEnabled(url: string): boolean {
  const outlook = outlookMcpKind(url);
  if (outlook !== null) return connectorEnabled(outlook === "mail" ? OUTLOOK_MAIL_SLUG : OUTLOOK_CALENDAR_SLUG);
  return withoutTrailingSlashes(url) !== META_ADS_MCP_URL || connectorEnabled("meta-ads");
}

function withoutTrailingSlashes(url: string): string {
  const parsed = URL.parse(url);
  return parsed === null ? url : `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}
