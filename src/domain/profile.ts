import type { Model } from "../core/storage.js";

export interface Profile extends Model {
  id: string;
  type: "profile";
  displayName: string;
  bio?: string;
  updatedAt: number;
}
