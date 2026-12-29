import {
  PROVIDER_NAMES,
  type ProviderAdapter,
  type ProviderCredentials,
  type ProviderName,
  type RefreshedAccessToken,
} from "./types.js";

export type ProviderOAuthService = {
  start(): Promise<string>;
  complete(input: { code: string; state: string }): Promise<unknown>;
  refreshAccessToken(credentials: ProviderCredentials): Promise<RefreshedAccessToken>;
};

export type ProviderEntry = {
  name: ProviderName;
  displayName: string;
  adapter: ProviderAdapter;
  oauth: ProviderOAuthService;
};

export type ProviderRegistry = {
  get(name: string): ProviderEntry | undefined;
  list(): ProviderEntry[];
  adapters(): Partial<Record<ProviderName, ProviderAdapter>>;
};

export function isProviderName(value: string): value is ProviderName {
  return (PROVIDER_NAMES as readonly string[]).includes(value);
}

export function createProviderRegistry(entries: ProviderEntry[]): ProviderRegistry {
  const snapshot = [...entries];

  const byName = new Map<ProviderName, ProviderEntry>();
  for (const entry of snapshot) {
    if (byName.has(entry.name)) {
      throw new Error(`Duplicate provider registered: "${entry.name}"`);
    }
    byName.set(entry.name, entry);
  }

  return {
    get(name: string): ProviderEntry | undefined {
      if (!isProviderName(name)) return undefined;
      return byName.get(name);
    },
    list(): ProviderEntry[] {
      return [...snapshot];
    },
    adapters(): Partial<Record<ProviderName, ProviderAdapter>> {
      const map: Partial<Record<ProviderName, ProviderAdapter>> = {};
      for (const entry of snapshot) map[entry.name] = entry.adapter;
      return map;
    },
  };
}
