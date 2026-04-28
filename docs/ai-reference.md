# AI Reference

이 문서는 다른 AI 또는 자동화 에이전트가 이 저장소를 이어서 다룰 때 참고할 짧은 작업 가이드다.

## 1. 먼저 읽을 문서

작업을 시작할 때는 아래 순서로 읽는 것이 좋다.

1. [basic-requirements.md](./basic-requirements.md)
2. [npm-module-design.md](./npm-module-design.md)
3. [module-spec.md](./module-spec.md)
4. [react-chat-sync.md](./react-chat-sync.md)
5. [react-multi-client-demo.md](./react-multi-client-demo.md)
6. [todo.md](./todo.md)

이 순서는 “공통 규칙 -> npm 공개 경계 -> 상세 스펙 -> UI 연동 -> 남은 작업” 순서다.

## 2. 현재 설계 축

현재 패키지는 크게 4개 축이다.

- `serverless-socket`
  안정 client facade. 브라우저 친화적이어야 한다.
- `serverless-socket/client-v1`
  연결, 세션, request-response, chunk, profile API의 기준선이다.
- `serverless-socket/client-v2`
  채팅 mirror sync, scheduler, monitor snapshot 실험 레이어다.
- `serverless-socket/server`
  mock 서버와 실제 서버 adapter가 공유할 서버 runtime 경계다.

## 3. 건드릴 때 조심할 것

- 루트 entry는 Node 전용 import를 가져오면 안 된다.
- Node 전용 `ws` helper는 `serverless-socket/node`에만 둔다.
- `client-v1`은 안정 기준선이므로 변경 시 회귀 spec를 먼저 확인한다.
- `client-v2`는 실험 레이어지만 React monitor API는 문서화된 공개 계약으로 본다.
- `Date.now()`를 직접 쓰지 말고 `nowMs()`를 사용한다.
- 에러는 `SocketError`와 에러 코드 테이블을 기준으로 만든다.
- 새 기능에는 대응하는 `*.spec.ts`를 같이 추가한다.
- 문서 링크에는 절대 경로를 넣지 않는다.

## 4. 자주 쓰는 명령

타입 체크:

```bash
npm run check
```

배포용 빌드:

```bash
npm run build
```

전체 spec:

```bash
npm run spec
```

React 다중 클라이언트 데모 타입 체크:

```bash
npm run web:check
```

React 다중 클라이언트 데모 실행:

```bash
npm run start:mock
npm run web:dev
```

패키지 내용 확인:

```bash
npm pack --dry-run
```

홈 npm cache 권한 문제가 있으면 임시 cache를 지정한다.

```bash
npm_config_cache=/tmp/serverless-socket-npm-cache npm pack --dry-run
```

## 5. 공개 import 예시

안정 profile API:

```ts
import { ProfileServiceClient, SessionClientLayer } from "serverless-socket";
```

Node WebSocket factory:

```ts
import { createNodeWebSocketFactory } from "serverless-socket/node";
```

채팅 sync:

```ts
import { ChatSyncClientV2 } from "serverless-socket/client-v2";
```

서버 adapter:

```ts
import { ServerRuntime } from "serverless-socket/server";
```

## 6. 예제 위치

- Browser profile flow: [browser-profile.ts](../examples/browser-profile.ts)
- Node profile flow: [node-profile.ts](../examples/node-profile.ts)
- React chat sync hook: [react-chat-sync.tsx](../examples/react-chat-sync.tsx)
- Server adapter sketch: [mock-server-adapter.ts](../examples/mock-server-adapter.ts)
- React multi-client demo app: [web/src/App.tsx](../web/src/App.tsx)

## 7. 다음 개선 후보

우선순위 높은 후보:

- `client-v2` React helper hook을 실제 패키지 export로 추가
- server adapter 예제를 실제 실행 가능한 integration example로 승격
- 패킷 예산 계산 helper를 공개 API로 노출할지 결정
- OpenTelemetry 또는 외부 logger adapter helper 추가
