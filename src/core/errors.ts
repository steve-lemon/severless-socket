export interface SocketErrorOptions {
  statusCode: number;
  nameCode: string;
  message: string;
  functionName: string;
  retryable?: boolean;
  cause?: unknown;
  details?: Record<string, unknown>;
}

export interface SocketErrorPayload {
  code: string;
  name: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export class SocketError extends Error {
  readonly statusCode: number;
  readonly nameCode: string;
  readonly functionName: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  override readonly cause?: unknown;

  constructor(options: SocketErrorOptions) {
    super(formatSocketErrorMessage(options.statusCode, options.nameCode, options.message, options.functionName));
    this.name = "SocketError";
    this.statusCode = options.statusCode;
    this.nameCode = options.nameCode;
    this.functionName = options.functionName;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.cause = options.cause;
  }

  toPayload(): SocketErrorPayload {
    return {
      code: String(this.statusCode),
      name: this.nameCode,
      message: this.message,
      retryable: this.retryable,
      details: this.details
    };
  }

  static wrap(error: unknown, fallback: SocketErrorOptions): SocketError {
    if (error instanceof SocketError) {
      return error;
    }
    return new SocketError({
      ...fallback,
      cause: error
    });
  }

  static fromPayload(payload: Record<string, unknown>, fallbackFunctionName = "handleMessage"): SocketError {
    const statusCode = parseStatusCode(payload.code);
    const nameCode = typeof payload.name === "string" ? payload.name : "SOCKET_ERROR";
    const message = extractCoreMessage(typeof payload.message === "string" ? payload.message : "Unknown socket error");
    const retryable = typeof payload.retryable === "boolean" ? payload.retryable : false;

    return new SocketError({
      statusCode,
      nameCode,
      message,
      functionName: fallbackFunctionName,
      retryable,
      details: isRecord(payload.details) ? payload.details : undefined
    });
  }
}

export function formatSocketErrorMessage(
  statusCode: number,
  nameCode: string,
  message: string,
  functionName: string
): string {
  return `${statusCode} ${nameCode} - ${message} @${functionName}()`;
}

function parseStatusCode(value: unknown): number {
  if (typeof value === "string" && /^\d{3}$/.test(value)) {
    return Number(value);
  }
  if (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 999) {
    return value;
  }
  return 400;
}

function extractCoreMessage(message: string): string {
  const match = message.match(/^\d{3}\s+[A-Z_]+\s+-\s+(.*?)\s+@[A-Za-z0-9_]+\(\)$/);
  return match?.[1] ?? message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
