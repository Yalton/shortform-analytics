/** A normalized view of an outgoing request, handed to a mock handler. */
export type MockRequest = {
  url: URL;
  method: string;
  body: string;
  searchParams: URLSearchParams;
};

/** Produces the response payload for one mocked route. */
export type MockHandler = (request: MockRequest, now: Date) => unknown;

/** A provider's set of mocked routes, keyed by exact origin + pathname. */
export type ProviderMockDefinition = {
  /** Matched against `${url.origin}${url.pathname}`, exactly. */
  routes: Record<string, MockHandler>;
};
