// @ts-nocheck -- run directly with `node --test src/lib/httpClientConfig.test.ts`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  endpointClientConfigHint,
  endpointClientConfigText,
  endpointClientConfigUrl,
} from "./httpClientConfig.ts";

test("each protocol uses only its own scheme, address and port", () => {
  const http = { bindAddr: "127.0.0.1", port: "8790" };
  const https = { bindAddr: "127.0.0.1", port: "8843" };
  assert.equal(endpointClientConfigUrl("http", http), "http://127.0.0.1:8790/mcp");
  assert.equal(endpointClientConfigUrl("https", https), "https://127.0.0.1:8843/mcp");
  assert.equal(
    endpointClientConfigUrl("http", { bindAddr: "localhost", port: "9000" }),
    "http://localhost:9000/mcp",
  );
  assert.equal(
    endpointClientConfigUrl("https", { bindAddr: "0.0.0.0", port: "9443" }),
    "https://0.0.0.0:9443/mcp",
  );
  // Empty ports fall back to the protocol default, not the other protocol's.
  assert.equal(endpointClientConfigUrl("http", { bindAddr: "", port: "" }), "http://127.0.0.1:8790/mcp");
  assert.equal(endpointClientConfigUrl("https", { bindAddr: "", port: "" }), "https://127.0.0.1:8843/mcp");
});

test("IPv6 bind addresses are bracketed in each protocol URL", () => {
  assert.equal(
    endpointClientConfigUrl("http", { bindAddr: "::1", port: "8790" }),
    "http://[::1]:8790/mcp",
  );
  assert.equal(
    endpointClientConfigUrl("https", { bindAddr: "[::1]", port: "8843" }),
    "https://[::1]:8843/mcp",
  );
});

test("each config is a placeholder-token Streamable HTTP entry for one protocol only", () => {
  const httpText = endpointClientConfigText("http", { bindAddr: "127.0.0.1", port: "8790" });
  const httpsText = endpointClientConfigText("https", { bindAddr: "127.0.0.1", port: "8843" });
  assert.deepEqual(JSON.parse(httpText), {
    mcpServers: {
      vein: {
        type: "http",
        url: "http://127.0.0.1:8790/mcp",
        headers: { Authorization: "Bearer <访问令牌>" },
      },
    },
  });
  assert.deepEqual(JSON.parse(httpsText), {
    mcpServers: {
      vein: {
        type: "http",
        url: "https://127.0.0.1:8843/mcp",
        headers: { Authorization: "Bearer <访问令牌>" },
      },
    },
  });
  // HTTP config never contains an https URL and vice versa.
  assert.ok(!httpText.includes("https://"));
  assert.ok(!httpsText.includes("http://"));
  assert.ok(httpText.includes("Bearer <访问令牌>"));
  assert.ok(httpsText.includes("Bearer <访问令牌>"));
  assert.ok(!httpText.includes("vein_"));
  assert.ok(!httpsText.includes("vein_"));
});

test("hints point at the endpoint URL of their own protocol", () => {
  assert.equal(
    endpointClientConfigHint("http", { bindAddr: "127.0.0.1", port: "8790" }),
    "仅包含 HTTP 地址（http://127.0.0.1:8790/mcp）。",
  );
  assert.equal(
    endpointClientConfigHint("https", { bindAddr: "127.0.0.1", port: "8843" }),
    "仅包含 HTTPS 地址（https://127.0.0.1:8843/mcp）。",
  );
});
