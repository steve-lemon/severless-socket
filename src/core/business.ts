import type { Envelope, SessionState } from "./types.js";
import type { StorageSupportable } from "./storage.js";
import { nowMs } from "./time.js";
import type { Profile } from "../domain/profile.js";

export interface BusinessRequestContext {
  session: SessionState;
  action: string;
  payload: Record<string, unknown>;
  resolveTransfer: (transferId: string) => Promise<ResolvedTransfer>;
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

export interface ResolvedTransfer {
  payload: string;
  totalSize: number;
  checksum: string;
  filePaths: string[];
  fieldPath?: string;
  contentType?: string;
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
    const hydratedUpdates = await this.hydrateProfileThumbnail(updates, context);
    const next = await this.storage.set(profileId, {
      ...current,
      ...hydratedUpdates,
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

  private async hydrateProfileThumbnail(
    updates: Record<string, unknown>,
    context: BusinessRequestContext
  ): Promise<Record<string, unknown>> {
    const thumbnail = isRecord(updates.thumbnail) ? { ...updates.thumbnail } : undefined;
    if (!thumbnail) {
      return updates;
    }

    const transferId = typeof thumbnail.transferId === "string" ? thumbnail.transferId : undefined;
    if (!transferId) {
      return updates;
    }

    const resolved = await context.resolveTransfer(transferId);
    const { transferId: _transferId, ...thumbnailWithoutTransfer } = thumbnail;
    const nextThumbnail = {
      ...thumbnailWithoutTransfer,
      contentType:
        typeof thumbnail.contentType === "string" ? thumbnail.contentType : resolved.contentType ?? "application/octet-stream",
      data: resolved.payload,
      byteLength: resolved.totalSize,
      checksum: resolved.checksum,
      receivedFiles: resolved.filePaths
    };
    return {
      ...updates,
      thumbnail: nextThumbnail
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
