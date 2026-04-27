import type { Profile } from "../domain/profile.js";
import type { HookEvent, ProfileService } from "./types.js";
import { SessionClientLayer } from "./session-layer.js";

const DEFAULT_THUMBNAIL_INLINE_PACKET_BYTES = 4096;
const DEFAULT_THUMBNAIL_CHUNK_BYTES = 1024;

export class ProfileServiceClient implements ProfileService {
  constructor(private readonly sessionLayer: SessionClientLayer) {}

  async getProfile(id: string): Promise<Profile> {
    return this.sessionLayer.invoke<Profile>("profile.get", { id }, { retryable: true });
  }

  async setProfile(id: string, updates: Partial<Profile> = {}): Promise<Profile> {
    const thumbnail = updates.thumbnail;
    if (thumbnail?.data && getUtf8ByteLength(thumbnail.data) > DEFAULT_THUMBNAIL_INLINE_PACKET_BYTES) {
      const upload = await this.sessionLayer.uploadChunkedData({
        fieldPath: "thumbnail.data",
        contentType: thumbnail.contentType,
        data: thumbnail.data,
        chunkBytes: DEFAULT_THUMBNAIL_CHUNK_BYTES,
        parallel: false
      });

      return this.sessionLayer.invoke<Profile>("profile.set", {
        id,
        updates: {
          ...updates,
          thumbnail: {
            ...thumbnail,
            data: "",
            byteLength: upload.totalSize,
            transferId: upload.transferId
          }
        }
      });
    }

    return this.sessionLayer.invoke<Profile>("profile.set", { id, updates });
  }

  onHook(listener: (hook: HookEvent<Profile>) => void): () => void {
    return this.sessionLayer.onHook((hook) => {
      listener(hook as HookEvent<Profile>);
    });
  }
}

function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
