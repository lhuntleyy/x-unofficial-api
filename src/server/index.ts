import { XClient } from "../client.ts";
import { startXApiServer } from "./app.ts";

const client = XClient.fromEnv(process.env);
const port = Number(process.env.PORT ?? "3000");
const hostname = process.env.HOST?.trim() || "127.0.0.1";
const apiKey = process.env.API_KEY?.trim() || undefined;
const corsOrigin = process.env.CORS_ORIGIN?.trim() || "*";

const server = startXApiServer(client, { port, hostname, apiKey, corsOrigin });
const health = client.healthCheck();

console.log(
  `[x-unofficial-api] listening on ${server.url} | accounts=${health.accountCount} | operations=${health.operationCount} | auth=${apiKey ? "api-key" : "open"}`,
);
