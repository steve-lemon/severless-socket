import type { Profile } from "../domain/profile.js";
import type { HookEvent, ProfileService } from "./types.js";
import { SessionClientLayer } from "./session-layer.js";

export class ProfileServiceClient implements ProfileService {
  constructor(private readonly sessionLayer: SessionClientLayer) {}

  async getProfile(id: string): Promise<Profile> {
    return this.sessionLayer.invoke<Profile>("profile.get", { id }, { retryable: true });
  }

  async setProfile(id: string, updates: Partial<Profile> = {}): Promise<Profile> {
    return this.sessionLayer.invoke<Profile>("profile.set", { id, updates });
  }

  onHook(listener: (hook: HookEvent<Profile>) => void): () => void {
    return this.sessionLayer.onHook((hook) => {
      listener(hook as HookEvent<Profile>);
    });
  }
}
