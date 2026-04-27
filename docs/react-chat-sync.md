# React Integration For `client-v2`

이 문서는 [src/client-v2/chat-sync-client.ts](../src/client-v2/chat-sync-client.ts) 기반의 채팅 동기화 엔진을 React 같은 UI 프로그램에 연결하는 방법을 설명한다.

핵심 목표는 아래 3가지다.

- room 데이터 렌더링
- sync 엔진 상태 실시간 모니터링
- 성능/지연 시간 지표 수집

## 1. 권장 역할 분리

React에서 붙일 때는 보통 아래처럼 나누는 것이 가장 단순하다.

- `SessionClientLayer`
  연결, 세션, heartbeat, reconnect 담당
- `ChatSyncClientV2`
  room mirror, sync scheduler, hook 처리 담당
- React component / hook
  snapshot subscribe, monitor subscribe, UI 렌더링 담당

즉 React 컴포넌트가 직접 WebSocket을 다루지 않고, `ChatSyncClientV2`가 이미 정리해 놓은 상태를 구독하는 구조가 권장된다.

## 2. 주요 클래스

현재 기준에서 `client-v2`는 [src/client](../src/client) facade가 아니라 [src/client-v2](../src/client-v2) 아래에 직접 존재한다.

정리하면:

- `src/client`
  `client-v1` 호환 facade
- `src/client-v2`
  채팅 동기화 엔진 실험 레이어

### 2.1 SessionClientLayer

보통 먼저 `client-v1`의 세션 레이어를 transport로 생성한다.

```ts
import { SessionClientLayer } from "../src/client/session-layer.js";

const sessionLayer = new SessionClientLayer({
  url: "wss://example.com/ws",
  authToken: "issued-token",
  clientKind: "browser"
});
```

### 2.2 ChatSyncClientV2

그 위에 채팅 sync 엔진을 얹는다.

```ts
import { ChatSyncClientV2 } from "../src/client-v2/chat-sync-client.js";

const chatSync = new ChatSyncClientV2(sessionLayer, {
  maxConcurrentSyncs: 2,
  activeFreshnessBudgetMs: 1_000,
  backgroundFreshnessBudgetMs: 10_000
});
```

## 3. React에서 가장 기본적인 사용 패턴

아래 패턴이 가장 실용적이다.

```tsx
import { useEffect, useRef, useState } from "react";
import { SessionClientLayer } from "../src/client/session-layer.js";
import { ChatSyncClientV2 } from "../src/client-v2/chat-sync-client.js";
import type {
  ChatRoomSnapshot,
  ChatSyncMonitorSnapshot
} from "../src/client-v2/types.js";

export function useChatRoom(roomId: string, authToken: string) {
  const sessionRef = useRef<SessionClientLayer | null>(null);
  const syncRef = useRef<ChatSyncClientV2 | null>(null);

  const [room, setRoom] = useState<ChatRoomSnapshot | null>(null);
  const [monitor, setMonitor] = useState<ChatSyncMonitorSnapshot | null>(null);

  useEffect(() => {
    const session = new SessionClientLayer({
      url: "wss://example.com/ws",
      authToken,
      clientKind: "browser"
    });
    const sync = new ChatSyncClientV2(session);

    sessionRef.current = session;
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
      sessionRef.current = null;
      syncRef.current = null;
    };
  }, [roomId, authToken]);

  return {
    room,
    monitor,
    sendMessage: async (text: string) => {
      return await syncRef.current?.sendMessage(roomId, text);
    }
  };
}
```

이 패턴의 장점은 다음과 같다.

- React state는 `snapshot`만 들고 있으면 된다.
- 내부 reconnect/sync는 `ChatSyncClientV2`가 처리한다.
- 컴포넌트는 `items`, `needsSync`, `activeSyncs` 같은 결과만 렌더링하면 된다.

## 4. React에서 어떤 state를 들고 있으면 좋은가

UI에서는 보통 아래 3종류를 나눠 들고 있으면 편하다.

### 4.1 Room Snapshot

room 자체 렌더링에 사용한다.

타입: `ChatRoomSnapshot`

주요 필드:

- `roomId`
- `priority`
- `knownLatestSeq`
- `appliedLatestSeq`
- `holes`
- `items`

의미:

- `knownLatestSeq`
  서버가 알고 있는 최신 tail
- `appliedLatestSeq`
  현재 클라이언트 mirror에 실제 반영된 마지막 seq
- `holes`
  중간에 비어 있는 seq 목록
- `items`
  confirmed + pending 메시지 배열

### 4.2 Monitor Snapshot

엔진 상태 패널이나 디버그 overlay에 사용한다.

타입: `ChatSyncMonitorSnapshot`

주요 필드:

- `queueDepth`
- `activeSyncs`
- `backgroundWaiting`
- `watchedRooms`
- `activeRooms`
- `roomsNeedingSync`
- `pendingOutboundMessages`
- `maxConcurrentSyncs`
- `rooms`

의미:

- `queueDepth`
  scheduler 큐에 대기 중인 sync 작업 수
- `activeSyncs`
  현재 실행 중인 sync 작업 수
- `roomsNeedingSync`
  `knownLatestSeq > appliedLatestSeq` 인 room 개수
- `pendingOutboundMessages`
  아직 confirmed 되지 않은 local pending 메시지 총 개수

### 4.3 Event / Metric Stream

일회성 토스트, 디버그 패널, 성능 추적에 사용한다.

타입:

- `ChatSyncEvent`
- `ChatSyncMetric`
- `ChatSyncMonitorUpdate`

보통 React에서는 전체 이벤트를 다 state에 쌓기보다:

- 최근 N개만 debug panel에 보관
- 성능 metric만 별도 analytics로 전송
- 화면 렌더링은 `snapshot` 기준

으로 나누는 편이 좋다.

## 5. 타입 정리

### 5.1 `ChatSyncItem`

```ts
interface ChatSyncItem extends ChatMessage {
  state: "pending" | "acked" | "confirmed" | "missing" | "deleted" | "failed";
}
```

UI에서는 보통 이렇게 해석하면 된다.

- `pending`
  로컬 입력 직후, 아직 서버 확정 전
- `confirmed`
  서버 seq가 부여되어 mirror에 반영 완료
- `failed`
  재시도 또는 오류 표시 필요

### 5.2 `ChatSyncRoomMonitor`

```ts
interface ChatSyncRoomMonitor {
  roomId: string;
  priority: SyncPriority;
  effectivePriority: SyncPriority;
  isActive: boolean;
  knownLatestSeq: number;
  appliedLatestSeq: number;
  pendingCount: number;
  confirmedCount: number;
  needsSync: boolean;
  consecutiveSyncFailures: number;
  syncBackoffUntil?: number;
  latestObservedAt?: number;
  lastSyncedAt?: number;
}
```

UI에서는 특히 아래 필드가 유용하다.

- `needsSync`
  room에 아직 따라잡지 못한 tail이 있는지
- `consecutiveSyncFailures`
  네트워크 상태가 나쁜 room인지
- `syncBackoffUntil`
  재시도 전 대기 중인지
- `effectivePriority`
  최신 tail 때문에 우선순위가 일시 승격되었는지

### 5.3 `ChatSyncMonitorUpdate`

```ts
interface ChatSyncMonitorUpdate {
  reason: "room-state" | "scheduler" | "metric" | "event" | "lifecycle";
  at: number;
  roomId?: string;
  event?: ChatSyncEvent;
  metric?: ChatSyncMetric;
  snapshot: ChatSyncMonitorSnapshot;
}
```

이 타입은 React에서 가장 쓰기 좋다.

- `reason`
  왜 update가 발생했는지
- `snapshot`
  지금 UI가 렌더링하면 되는 최신 집계 상태
- `event` / `metric`
  필요하면 세부 원인까지 함께 사용 가능

즉 `update.snapshot`을 state로 넣고, `reason`으로 부가 동작을 분기하면 된다.

## 6. 추천 Hook 패턴

### 6.1 `useChatSyncMonitor()`

엔진 전체 상태를 보는 hook 예시:

```tsx
import { useEffect, useState } from "react";
import type { ChatSyncClientV2 } from "../src/client-v2/chat-sync-client.js";
import type { ChatSyncMonitorSnapshot } from "../src/client-v2/types.js";

export function useChatSyncMonitor(client: ChatSyncClientV2 | null) {
  const [snapshot, setSnapshot] = useState<ChatSyncMonitorSnapshot | null>(
    client ? client.getMonitorSnapshot() : null
  );

  useEffect(() => {
    if (!client) {
      setSnapshot(null);
      return;
    }

    setSnapshot(client.getMonitorSnapshot());
    return client.onMonitorUpdate((update) => {
      setSnapshot(update.snapshot);
    });
  }, [client]);

  return snapshot;
}
```

### 6.2 `useRoomMessages()`

특정 room 메시지만 표시하는 hook 예시:

```tsx
import { useEffect, useState } from "react";
import type { ChatSyncClientV2 } from "../src/client-v2/chat-sync-client.js";
import type { ChatRoomSnapshot } from "../src/client-v2/types.js";

export function useRoomMessages(client: ChatSyncClientV2 | null, roomId: string) {
  const [room, setRoom] = useState<ChatRoomSnapshot | null>(null);

  useEffect(() => {
    if (!client) {
      setRoom(null);
      return;
    }

    setRoom(client.getRoomSnapshot(roomId) ?? null);
    return client.onRoomUpdated((snapshot) => {
      if (snapshot.roomId === roomId) {
        setRoom(snapshot);
      }
    });
  }, [client, roomId]);

  return room;
}
```

## 7. 성능 패널 예시

React에서 아래 같은 디버그 패널을 쉽게 만들 수 있다.

```tsx
function SyncDebugPanel({ monitor }: { monitor: ChatSyncMonitorSnapshot | null }) {
  if (!monitor) {
    return null;
  }

  return (
    <aside>
      <div>Queue: {monitor.queueDepth}</div>
      <div>Active Syncs: {monitor.activeSyncs}</div>
      <div>Rooms Needing Sync: {monitor.roomsNeedingSync}</div>
      <div>Pending Outbound: {monitor.pendingOutboundMessages}</div>
      <ul>
        {monitor.rooms.map((room) => (
          <li key={room.roomId}>
            {room.roomId} / active={String(room.isActive)} / needsSync={String(room.needsSync)}
          </li>
        ))}
      </ul>
    </aside>
  );
}
```

## 8. 성능 측정값 해석

현재 채팅 sync 엔진은 다음 지표를 제공한다.

### 8.1 `message.loop.pending_visible_ms`

의미:

- `sendMessage()` 호출 시작
- local pending item 생성
- room snapshot emit
- UI가 pending 상태로 렌더링할 수 있는 시점

즉 "입력 후 즉시 보이기까지"의 체감 지연에 가깝다.

### 8.2 `message.loop.confirmed_visible_ms`

의미:

- `sendMessage()` 호출 시작
- 서버 응답 수신
- confirmed item 반영
- UI가 confirmed 상태로 렌더링할 수 있는 시점

즉 "서버 확정이 사용자 화면에 반영되기까지"의 지연이다.

## 9. React에서의 권장 운영 방식

### 9.1 렌더링 기준

- 메시지 목록은 `ChatRoomSnapshot.items`
- 상태 배지/오류 표시는 `ChatSyncItem.state`
- 상단 배너나 sync indicator는 `ChatSyncMonitorSnapshot`

### 9.2 너무 자주 렌더링되는 것이 걱정될 때

아래 전략을 권장한다.

- room 화면은 `onRoomUpdated()`만 사용
- 전역 진단 패널만 `onMonitorUpdate()` 사용
- metric/event 로그는 화면 state가 아니라 외부 logger/analytics로 전송

즉 모든 컴포넌트가 monitor 전체를 구독하지 않도록 역할을 나누는 편이 좋다.

### 9.3 다중 room UI일 때

- room 리스트: `monitor.snapshot.rooms`
- 실제 채팅 본문: 현재 선택된 room의 `ChatRoomSnapshot`
- 사이드바 badge: `needsSync`, `pendingCount`, `consecutiveSyncFailures`

이 구조가 가장 단순하다.

## 10. 추천 import 기준

현재 저장소 기준 권장 import는 아래와 같다.

```ts
import { SessionClientLayer } from "../src/client/session-layer.js";
import { ChatSyncClientV2 } from "../src/client-v2/chat-sync-client.js";
import type {
  ChatRoomSnapshot,
  ChatSyncItem,
  ChatSyncMetric,
  ChatSyncMonitorSnapshot,
  ChatSyncMonitorUpdate
} from "../src/client-v2/types.js";
```

## 11. 체크리스트

React에 붙일 때 최소 체크 항목:

- `SessionClientLayer`는 컴포넌트마다 새로 만들지 말고 scope를 분명히 유지할 것
- `dispose()`와 `disconnect()` 정리를 unmount 시 반드시 수행할 것
- room 렌더링은 `onRoomUpdated()`, 엔진 모니터링은 `onMonitorUpdate()`로 분리할 것
- `message.loop.pending_visible_ms`, `message.loop.confirmed_visible_ms`를 성능 추적으로 수집할 것
- 개발 중에는 `detailedLogging=true`, 운영 중에는 필요 시에만 활성화할 것
