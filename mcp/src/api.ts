import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_URL = "http://localhost:5010";
export const DEFAULT_TOKEN_FILE = join(homedir(), ".config", "shortform-analytics", "token");

export type ApiConfig = { baseUrl: string; tokenFile: string };

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    baseUrl: (env.ANALYTICS_URL || DEFAULT_URL).replace(/\/+$/, ""),
    tokenFile: env.ANALYTICS_TOKEN_FILE || DEFAULT_TOKEN_FILE,
  };
}

export async function apiGet(
  config: ApiConfig,
  path: string,
  query: Record<string, string | number | undefined> = {},
): Promise<any> {
  // Read per call so a rotated token takes effect without restarting the server.
  const token = readFileSync(config.tokenFile, "utf8").trim();
  const url = new URL(config.baseUrl + path);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`analytics API ${res.status} for ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}
