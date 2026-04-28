# NPM Module Design

이 문서는 지금까지의 요구사항을 기준으로 `serverless-socket`을 npm 모듈로 소비할 때의 단순한 설계안을 정리한다.

목표:

- 기본 사용자는 안정적인 `client-v1` facade를 쉽게 사용한다.
- 채팅 동기화 실험은 `client-v2` subpath로 분리한다.
- Node 전용 의존성은 브라우저 기본 entry에 섞지 않는다.
- mock/real conformance와 서버 이식에 필요한 코어는 별도 entry로 둔다.

## 1. 설계 요약

패키지는 크게 4개의 공개 축으로 나뉜다.

- Stable Client
  연결, 세션, profile 비즈니스 API를 제공하는 기본 진입점
- Sync Client
  채팅형 mirror sync, scheduler, monitor snapshot을 제공하는 `client-v2`
- Shared Core
  에러, 시간, 저장소 계약, packet 유틸, logger 계약
- Server Core
  mock 서버와 실제 서버 adapter가 공유할 수 있는 runtime 코어

기본 원칙:

- `serverless-socket` 루트 import는 브라우저 친화적이어야 한다.
- Node 전용 `ws` factory는 `serverless-socket/node`에서만 가져온다.
- 서버 런타임은 `serverless-socket/server`에서만 가져온다.
- 실험적인 sync 엔진은 `serverless-socket/client-v2`로 분리한다.

## 2. 공개 Entry Points

| Entry | 목적 | 런타임 |
| --- | --- | --- |
| `serverless-socket` | 안정 client facade, 공통 에러/시간/도메인 타입 | Browser / Node |
| `serverless-socket/client` | 현재 안정 client facade | Browser / Node |
| `serverless-socket/client-v1` | 기존 세션/비즈니스 구현 고정 버전 | Browser / Node |
| `serverless-socket/client-v2` | 채팅 mirror sync 엔진 | Browser / Node |
| `serverless-socket/node` | Node용 WebSocket factory | Node |
| `serverless-socket/core` | 공통 타입, 에러, 저장소, packet, logger | 주로 Node / shared |
| `serverless-socket/domain` | `Profile`, `ChatMessage` 같은 도메인 타입 | Browser / Node |
| `serverless-socket/server` | mock/real 서버 adapter용 runtime | Node |
| `serverless-socket/mock-server` | mock 서버 실행 entry | Node |

## 3. 기본 사용 예시

브라우저 기본 사용:

```ts
import { ProfileServiceClient, SessionClientLayer } from "serverless-socket";

const session = new SessionClientLayer({
  url: "wss://example.com/ws",
  authToken: "issued-token",
  clientKind: "browser"
});

const profiles = new ProfileServiceClient(session);
const profile = await profiles.getProfile("profile-1");
```

Node 사용:

```ts
import { ProfileServiceClient, SessionClientLayer } from "serverless-socket";
import { createNodeWebSocketFactory } from "serverless-socket/node";

const session = new SessionClientLayer({
  url: "ws://127.0.0.1:8787/ws",
  authToken: "valid-test-token",
  clientKind: "node",
  webSocketFactory: createNodeWebSocketFactory()
});

const profiles = new ProfileServiceClient(session);
```

채팅 sync 사용:

```ts
import { SessionClientLayer } from "serverless-socket";
import { ChatSyncClientV2 } from "serverless-socket/client-v2";

const session = new SessionClientLayer({
  url: "wss://example.com/ws",
  authToken: "issued-token",
  clientKind: "browser"
});

const chat = new ChatSyncClientV2(session, {
  maxConcurrentSyncs: 2
});

chat.onMonitorUpdate((update) => {
  console.log(update.snapshot.activeSyncs);
});

await chat.watchRoom("room-1", { isActive: true });
await chat.sendMessage("room-1", "hello");
```

## 4. Versioning Policy

현재 설계상 버전 의미는 아래처럼 둔다.

- `client-v1`
  안정 기준선이다. 기존 `src/client` facade는 이 구현을 가리킨다.
- `client-v2`
  채팅 sync 실험축이다. monitor snapshot, scheduler, mirror state 실험은 여기에서 발전시킨다.
- 루트 entry
  기본적으로 안정 API만 노출한다. 실험 API를 루트로 올릴 때는 문서와 spec가 먼저 정리되어야 한다.

## 5. Build And Pack

패키지 빌드:

```bash
npm run build
```

전체 검증:

```bash
npm run spec
```

패키지 내용 확인:

```bash
npm pack --dry-run
```

`build`는 배포 대상에서 spec를 제외한다. `spec`는 테스트 실행을 위해 spec까지 별도 컴파일한다.

## 6. Package Boundary

패키지 사용자는 내부 파일 경로를 직접 import하지 않는 것을 권장한다.

권장:

```ts
import { SessionClientLayer } from "serverless-socket";
import { ChatSyncClientV2 } from "serverless-socket/client-v2";
```

비권장:

```ts
import { SessionClientLayer } from "serverless-socket/dist/client-v1/session-layer.js";
```

이 경계를 유지해야 내부 파일 구조를 바꾸더라도 공개 API 호환성을 지킬 수 있다.

