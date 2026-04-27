import type { Envelope, SessionState } from "./types.js";
import type { StorageSupportable } from "./storage.js";
import { nowMs } from "./time.js";
import type { Profile } from "../domain/profile.js";
import type { ChatMessage, ChatRoom } from "../domain/chat.js";
import { randomUUID } from "node:crypto";

export interface BusinessRequestContext {
  session: SessionState;
  action: string;
  payload: Record<string, unknown>;
  resolveTransfer: (transferId: string) => Promise<ResolvedTransfer>;
  subscribeChannel: (channel: string) => Promise<void>;
  unsubscribeChannel: (channel: string) => Promise<void>;
}

export interface BusinessHook {
  hook: string;
  key: string;
  data: unknown;
  channel?: string;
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

export interface HeartbeatHintProvider {
  getHeartbeatHints(session: SessionState): Promise<Record<string, unknown>>;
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

const CHAT_ROOM_CHANNEL_PREFIX = "chat.room:";

export class ChatBusinessHandler implements BusinessHandler, HeartbeatHintProvider {
  constructor(private readonly storage: StorageSupportable<ChatRoom>) {}

  canHandle(action: string): boolean {
    return action === "chat.watch" || action === "chat.sync.range" || action === "chat.send";
  }

  async handle(context: BusinessRequestContext): Promise<BusinessRequestResult> {
    if (context.action === "chat.watch") {
      const roomId = requireString(context.payload.roomId, "roomId", "chat.watch");
      const room = await this.ensureRoom(roomId);
      await context.subscribeChannel(chatRoomChannel(roomId));
      return {
        data: {
          roomId,
          latestSeq: room.latestSeq,
          watched: true
        }
      };
    }

    if (context.action === "chat.sync.range") {
      const roomId = requireString(context.payload.roomId, "roomId", "chat.sync.range");
      const fromSeq = normalizePositiveInteger(context.payload.fromSeq, 1);
      const requestedLimit = normalizePositiveInteger(context.payload.limit, 50);
      const limit = Math.min(100, requestedLimit);
      const room = await this.ensureRoom(roomId);
      const upperBound = Math.min(
        room.latestSeq,
        normalizePositiveInteger(context.payload.toSeq, Math.min(room.latestSeq, fromSeq + limit - 1))
      );
      const items = room.items.filter((item) => item.serverSeq >= fromSeq && item.serverSeq <= upperBound).slice(0, limit);
      const deliveredUntil = items.length > 0 ? items[items.length - 1]?.serverSeq ?? fromSeq - 1 : fromSeq - 1;
      const hasMore = deliveredUntil < upperBound || upperBound < room.latestSeq;
      return {
        data: {
          roomId,
          items,
          latestSeq: room.latestSeq,
          hasMore,
          nextFromSeq: deliveredUntil + 1
        }
      };
    }

    const roomId = requireString(context.payload.roomId, "roomId", "chat.send");
    const text = requireString(context.payload.text, "text", "chat.send");
    const clientMessageId = requireString(context.payload.clientMessageId, "clientMessageId", "chat.send");
    const room = await this.ensureRoom(roomId);
    const duplicate = room.items.find(
      (item) => item.clientMessageId === clientMessageId && item.authorId === context.session.userId
    );
    if (duplicate) {
      return {
        data: duplicate
      };
    }

    const nextSeq = room.latestSeq + 1;
    const nextItem: ChatMessage = {
      id: randomUUID(),
      type: "chat-message",
      roomId,
      serverSeq: nextSeq,
      clientMessageId,
      authorId: context.session.userId,
      text,
      createdAt: nowMs()
    };
    const saved = await this.storage.set(roomId, {
      ...room,
      latestSeq: nextSeq,
      items: [...room.items, nextItem],
      updatedAt: nowMs()
    });

    return {
      data: nextItem,
      hooks: [
        {
          hook: "chat.tail.updated",
          key: roomId,
          channel: chatRoomChannel(roomId),
          data: {
            roomId,
            latestSeq: saved.latestSeq,
            serverTime: nowMs()
          }
        }
      ]
    };
  }

  private async ensureRoom(roomId: string): Promise<ChatRoom> {
    try {
      return await this.storage.get(roomId);
    } catch {
      return this.storage.set(roomId, {
        id: roomId,
        type: "chat-room",
        latestSeq: 0,
        items: [],
        updatedAt: nowMs()
      });
    }
  }

  async getHeartbeatHints(session: SessionState): Promise<Record<string, unknown>> {
    const roomHeads: Array<{ roomId: string; latestSeq: number }> = [];
    for (const channel of session.subscriptions) {
      if (!channel.startsWith(CHAT_ROOM_CHANNEL_PREFIX)) {
        continue;
      }
      const roomId = channel.slice(CHAT_ROOM_CHANNEL_PREFIX.length);
      const room = await this.storage.get(roomId, false);
      roomHeads.push({
        roomId,
        latestSeq: room?.latestSeq ?? 0
      });
    }
    return { roomHeads };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireString(value: unknown, field: string, functionName: string): string {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  throw new Error(`${field} is required for ${functionName}.`);
}

function normalizePositiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function chatRoomChannel(roomId: string): string {
  return `${CHAT_ROOM_CHANNEL_PREFIX}${roomId}`;
}
