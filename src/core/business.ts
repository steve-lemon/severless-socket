import type { Envelope, SessionState } from "./types.js";
import type { StorageSupportable } from "./storage.js";
import { nowMs } from "./time.js";
import type { Profile } from "../domain/profile.js";

export interface BusinessRequestContext {
  session: SessionState;
  action: string;
  payload: Record<string, unknown>;
}

export interface BusinessHook {
  hook: string;
  key: string;
  data: unknown;
}

export interface BusinessRequestResult {
  data: unknown;
  hooks?: BusinessHook[];
}

export interface BusinessHandler {
  canHandle(action: string): boolean;
  handle(context: BusinessRequestContext): Promise<BusinessRequestResult>;
}

export class ProfileBusinessHandler implements BusinessHandler {
  constructor(private readonly storage: StorageSupportable<Profile>) {}

  canHandle(action: string): boolean {
    return action === "profile.get" || action === "profile.set";
  }

  async handle(context: BusinessRequestContext): Promise<BusinessRequestResult> {
    const profileId = typeof context.payload.id === "string" ? context.payload.id : context.session.userId;

    if (context.action === "profile.get") {
      const profile = await this.ensureProfile(profileId);
      return { data: profile };
    }

    const current = await this.ensureProfile(profileId);
    const updates = isRecord(context.payload.updates) ? context.payload.updates : {};
    const next = await this.storage.set(profileId, {
      ...current,
      ...updates,
      id: profileId,
      type: "profile",
      updatedAt: nowMs()
    });

    return {
      data: next,
      hooks: [
        {
          hook: "profile.updated",
          key: profileId,
          data: next
        }
      ]
    };
  }

  private async ensureProfile(profileId: string): Promise<Profile> {
    try {
      return await this.storage.get(profileId);
    } catch {
      const now = nowMs();
      return this.storage.set(profileId, {
        id: profileId,
        type: "profile",
        displayName: profileId,
        bio: "",
        updatedAt: now
      });
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
