export const DISABLED_CONNECTOR_SLUGS: ReadonlySet<string> = new Set(["outlook-mail", "outlook-calendar", "meta-ads"]);

export function connectorEnabled(slug: string): boolean {
  return !DISABLED_CONNECTOR_SLUGS.has(slug);
}
