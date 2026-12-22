const ACCESS_PROTECTED_HOST = "goahead-api.multicodegenius.com";

export function cloudflareAccessHeaders(
  target: string | URL,
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const token = environment.CF_ACCESS_TOKEN?.trim();
  if (!token || new URL(target).hostname !== ACCESS_PROTECTED_HOST) return {};
  return { "cf-access-token": token };
}
