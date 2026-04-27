export type ChatItemState = "pending" | "acked" | "confirmed" | "missing" | "deleted" | "failed";

export interface ChatMessage {
  id: string;
  type: "chat-message";
  roomId: string;
  serverSeq: number;
  clientMessageId: string;
  authorId: string;
  text: string;
  createdAt: number;
  state?: ChatItemState;
}

export interface ChatRoom {
  id: string;
  type: "chat-room";
  latestSeq: number;
  items: ChatMessage[];
  updatedAt: number;
}
