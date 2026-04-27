import { SOCKET_ERROR_CODE_TABLE, type SocketErrorCode } from "./error-codes.js";

export interface SocketErrorOptions {
  message?: string;
  functionName: string;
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
  readonly nameCode: SocketErrorCode;
  readonly functionName: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  override readonly cause?: unknown;

  constructor(code: SocketErrorCode, options: SocketErrorOptions) {
    const spec = SOCKET_ERROR_CODE_TABLE[code];
    const message = options.message ?? spec.defaultMessage;
    super(formatSocketErrorMessage(spec.statusCode, spec.nameCode, message, options.functionName));
    this.name = "SocketError";
    this.statusCode = spec.statusCode;
    this.nameCode = spec.nameCode;
    this.functionName = options.functionName;
    this.retryable = spec.retryable;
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

  static wrap(error: unknown, code: SocketErrorCode, fallback: SocketErrorOptions): SocketError {
    if (error instanceof SocketError) {
      return error;
    }
    return new SocketError(code, { ...fallback, cause: error });
  }

  static fromPayload(payload: Record<string, unknown>, fallbackFunctionName = "handleMessage"): SocketError {
    const statusCode = parseStatusCode(payload.code);
    const nameCode = typeof payload.name === "string" ? payload.name : "INTERNAL_RUNTIME_ERROR";
    const message = extractCoreMessage(typeof payload.message === "string" ? payload.message : "Unknown socket error");
    const tableCode = (nameCode in SOCKET_ERROR_CODE_TABLE ? nameCode : "INTERNAL_RUNTIME_ERROR") as SocketErrorCode;
    const error = new SocketError(tableCode, {
      message,
      functionName: fallbackFunctionName,
      details: isRecord(payload.details) ? payload.details : undefined
    });
    if (error.statusCode !== statusCode) {
      return new SocketError("INTERNAL_RUNTIME_ERROR", {
        message: `Unexpected error code mapping. expected=${error.statusCode} received=${statusCode}`,
        functionName: fallbackFunctionName,
        details: { payload }
      });
    }
    return error;
  }
}

export function getSocketErrorSpec(code: SocketErrorCode) {
  return SOCKET_ERROR_CODE_TABLE[code];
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
