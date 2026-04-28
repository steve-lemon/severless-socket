import { useEffect, useRef, useState } from "react";
import { SessionClientLayer } from "serverless-socket";
import { ChatSyncClientV2 } from "serverless-socket/client-v2";
import type {
  ChatRoomSnapshot,
  ChatSyncMonitorSnapshot
} from "serverless-socket/client-v2";

export function useChatRoom(roomId: string, authToken: string) {
  const syncRef = useRef<ChatSyncClientV2 | null>(null);
  const [room, setRoom] = useState<ChatRoomSnapshot | null>(null);
  const [monitor, setMonitor] = useState<ChatSyncMonitorSnapshot | null>(null);

  useEffect(() => {
    const session = new SessionClientLayer({
      url: "wss://example.com/ws",
      authToken,
      clientKind: "browser"
    });
    const sync = new ChatSyncClientV2(session, {
      maxConcurrentSyncs: 2,
      onSyncMetric: (metric) => {
        if (metric.name.startsWith("message.loop.")) {
          console.debug("[chat latency]", metric.name, metric.value);
        }
      }
    });

    syncRef.current = sync;

    const offRoom = sync.onRoomUpdated((snapshot) => {
      if (snapshot.roomId === roomId) {
        setRoom(snapshot);
      }
    });
    const offMonitor = sync.onMonitorUpdate((update) => {
      setMonitor(update.snapshot);
    });

    void sync.watchRoom(roomId, { priority: 1, isActive: true });

    return () => {
      offRoom();
      offMonitor();
      sync.dispose();
      void session.disconnect();
      syncRef.current = null;
    };
  }, [authToken, roomId]);

  return {
    room,
    monitor,
    sendMessage: (text: string) => syncRef.current?.sendMessage(roomId, text)
  };
}
