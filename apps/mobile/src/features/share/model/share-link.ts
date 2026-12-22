import { PRODUCT_LINK_PROTOCOL } from "@openbot/contracts/product-identity";

export function isIncomingShareLink(path: string): boolean {
  try {
    const url = new URL(path);
    return url.protocol === PRODUCT_LINK_PROTOCOL && url.host === "expo-sharing";
  } catch {
    return false;
  }
}
