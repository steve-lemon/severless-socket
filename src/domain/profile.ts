import type { Model } from "../core/storage.js";

export interface ProfileThumbnail {
  contentType: string;
  data: string;
  byteLength: number;
  checksum?: string;
  receivedFiles?: string[];
}

export interface Profile extends Model {
  id: string;
  type: "profile";
  displayName: string;
  bio?: string;
  thumbnail?: ProfileThumbnail;
  updatedAt: number;
}
