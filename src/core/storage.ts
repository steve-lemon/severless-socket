import { randomUUID } from "node:crypto";
import { nowMs } from "./time.js";

export interface Model {
  id?: string;
  type?: string;
}

export interface StorageSupportable<T extends Model> {
  get(id: string, throwable?: boolean): Promise<T>;
  set(id: string, model: T): Promise<T>;
  bodyToModel(body: Partial<T>, throwable?: boolean): T;
}

export class StorageNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = "StorageNotFoundError";
  }
}

export abstract class InMemoryNoSqlStorage<T extends Model> implements StorageSupportable<T> {
  protected readonly table = new Map<string, T>();

  async get(id: string, throwable = true): Promise<T> {
    const model = this.table.get(id);
    if (!model && throwable) {
      throw new StorageNotFoundError(`Model not found: ${id}`);
    }
    return this.cloneModel(model ? model : this.bodyToModel({ id } as Partial<T>, false));
  }

  async set(id: string, model: T): Promise<T> {
    const normalized = this.bodyToModel({ ...model, id }, true);
    this.table.set(id, this.cloneModel(normalized));
    return this.cloneModel(normalized);
  }

  abstract bodyToModel(body: Partial<T>, throwable?: boolean): T;

  protected cloneModel(model: T): T {
    return structuredClone(model);
  }
}

export interface SessionRecord extends Model {
  id: string;
  type: "session";
  userId: string;
  client: "browser" | "node" | "unknown";
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  subscriptions: string[];
  authToken?: string;
}

export class SessionStorageSupport extends InMemoryNoSqlStorage<SessionRecord> {
  bodyToModel(body: Partial<SessionRecord>, throwable = true): SessionRecord {
    const id = body.id ?? randomUUID();
    const userId = body.userId;
    const client = body.client ?? "unknown";
    const createdAt = body.createdAt ?? nowMs();
    const expiresAt = body.expiresAt ?? createdAt;
    const lastSeenAt = body.lastSeenAt ?? createdAt;
    const subscriptions = Array.isArray(body.subscriptions)
      ? body.subscriptions.filter((value): value is string => typeof value === "string")
      : [];

    if (throwable && !userId) {
      throw new Error("SessionRecord.userId is required.");
    }

    return {
      id,
      type: "session",
      userId: userId ?? "unknown-user",
      client,
      createdAt,
      expiresAt,
      lastSeenAt,
      subscriptions,
      authToken: body.authToken
    };
  }
}

export interface ProfileRecord extends Model {
  id: string;
  type: "profile";
  displayName: string;
  bio?: string;
  updatedAt: number;
}

export class ProfileStorageSupport extends InMemoryNoSqlStorage<ProfileRecord> {
  bodyToModel(body: Partial<ProfileRecord>, throwable = true): ProfileRecord {
    const id = body.id ?? randomUUID();
    const displayName = body.displayName ?? id;
    const updatedAt = body.updatedAt ?? nowMs();

    if (throwable && !displayName) {
      throw new Error("ProfileRecord.displayName is required.");
    }

    return {
      id,
      type: "profile",
      displayName,
      bio: body.bio ?? "",
      updatedAt
    };
  }
}
