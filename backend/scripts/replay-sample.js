const baseUrl = process.env.API_URL || "http://localhost:8080";
const now = new Date();
const signals = [
  {
    componentId: "RDBMS_PRIMARY_01",
    componentType: "RDBMS",
    message: "Connection pool exhausted",
    observedAt: now.toISOString(),
    payload: { latencyMs: 5400, errorRate: 0.38, region: "ap-south-1" }
  },
  {
    componentId: "RDBMS_PRIMARY_01",
    componentType: "RDBMS",
    message: "Write timeout",
    observedAt: new Date(now.getTime() + 250).toISOString(),
    payload: { query: "orders.insert", timeoutMs: 5000 }
  },
  {
    componentId: "MCP_HOST_07",
    componentType: "MCP",
    message: "Tool host unavailable after database retries",
    observedAt: new Date(now.getTime() + 1400).toISOString(),
    payload: { dependency: "RDBMS_PRIMARY_01", retryCount: 5 }
  }
];

const response = await fetch(`${baseUrl}/api/signals`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ signals })
});

console.log(response.status, await response.text());
