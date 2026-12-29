import type { ProviderMockDefinition } from "./types.js";

export function createMockFetcher(
  definition: ProviderMockDefinition,
  now: () => Date = () => new Date(),
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = new URL(input.toString());
    const key = `${url.origin}${url.pathname}`;
    const handler = definition.routes[key];

    if (!handler) {
      return new Response(JSON.stringify({ error: { code: "route_not_mocked", message: key } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    const payload = handler(
      {
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : "",
        searchParams: url.searchParams,
      },
      now(),
    );

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}
