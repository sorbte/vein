// Pure helpers for the AI & MCP settings view: copyable per-protocol client
// configurations. Kept free of React/DOM
// imports so `node --test` can execute them directly.

import { t } from "../i18n/core.ts";

export type ClientConfigProtocol = "http" | "https";

export interface EndpointConfigInput {
  bindAddr: string;
  port: string;
}

function hostForUrl(raw: string): string {
  const host = raw.trim() || "127.0.0.1";
  // Bracket bare IPv6 literals (for example `::1`) so `host:port` stays valid.
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/** URL for one protocol endpoint; it only ever uses that endpoint's address. */
export function endpointClientConfigUrl(
  protocol: ClientConfigProtocol,
  endpoint: EndpointConfigInput,
): string {
  const isHttps = protocol === "https";
  const scheme = isHttps ? "https" : "http";
  const host = hostForUrl(endpoint.bindAddr);
  const rawPort = endpoint.port.trim();
  const port = rawPort || (isHttps ? "8843" : "8790");
  return `${scheme}://${host}:${port}/mcp`;
}

/**
 * Client configuration for one endpoint. The token is intentionally a
 * placeholder; the user replaces it with that protocol's actual Bearer token.
 */
export function endpointClientConfigText(
  protocol: ClientConfigProtocol,
  endpoint: EndpointConfigInput,
): string {
  return JSON.stringify(
    {
      mcpServers: {
        vein: {
          type: "http",
          url: endpointClientConfigUrl(protocol, endpoint),
          headers: { Authorization: t("Bearer <访问令牌>") },
        },
      },
    },
    null,
    2,
  );
}

export function endpointClientConfigHint(
  protocol: ClientConfigProtocol,
  endpoint: EndpointConfigInput,
): string {
  return t("仅包含 {protocol} 地址（{url}）。", {
    protocol: protocol.toUpperCase(),
    url: endpointClientConfigUrl(protocol, endpoint),
  });
}
