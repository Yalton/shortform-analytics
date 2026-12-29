export type ProviderErrorCategory =
  | "authentication"
  | "authorization"
  | "rate_limit"
  | "temporary"
  | "unsupported_metric"
  | "malformed_response"
  | "application";

export type SafeError = {
  correlationId: string;
  category: ProviderErrorCategory;
  message: string;
};

export class ProviderError extends Error {
  readonly category: ProviderErrorCategory;
  readonly statusCode: number | undefined;
  /** Provider-specific error reason, e.g. YouTube's error.errors[0].reason. */
  readonly reason: string | undefined;

  constructor(
    category: ProviderErrorCategory,
    message: string,
    statusCode?: number,
    reason?: string,
  ) {
    super(message);
    this.name = "ProviderError";
    this.category = category;
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

export function classifyProviderStatus(status: number): ProviderErrorCategory {
  if (status === 401) return "authentication";
  if (status === 403) return "authorization";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "temporary";
  return "malformed_response";
}

export function toSafeError(error: unknown, correlationId: string): SafeError {
  if (error instanceof ProviderError) {
    return {
      correlationId,
      category: error.category,
      message: safeMessage(error.category),
    };
  }

  return {
    correlationId,
    category: "application",
    message: "The analytics operation could not be completed.",
  };
}

function safeMessage(category: ProviderErrorCategory): string {
  switch (category) {
    case "authentication":
      return "The provider authorization is no longer valid. Reconnect the account.";
    case "authorization":
      return "The provider authorization does not allow this operation.";
    case "rate_limit":
      return "The provider rate limit was reached. The account will retry later.";
    case "temporary":
      return "The provider is temporarily unavailable. The last good data is retained.";
    case "unsupported_metric":
      return "The provider does not expose this metric.";
    case "malformed_response":
      return "The provider returned an unexpected response. The last good data is retained.";
    case "application":
      return "The analytics operation could not be completed.";
  }
}
