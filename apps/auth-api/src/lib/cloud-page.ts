import { PRODUCT_IDENTITY } from "@openbot/contracts/product-identity";
import { redirect } from "@tanstack/solid-router";
import { PRICING_ROUTE } from "./pricing-page";

export function requireCloudPage(options: { location: { pathname: string } }): void {
  if (PRODUCT_IDENTITY.cloudServices) return;
  const path = options.location.pathname.replace(/\/$/u, "");
  const home = path.endsWith(PRICING_ROUTE) ? path.slice(0, -PRICING_ROUTE.length) : "";
  throw redirect({ href: home || "/", statusCode: 302 });
}
