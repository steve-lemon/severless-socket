# Network Fault Injection

mock 서버에서 실제 네트워크 불안정 상황을 재현하기 위한 저수준 fault 주입 도구 문서.

## 목적

- 재연결, 세션 복구, mirror sync 복구를 실전과 비슷한 조건에서 검증
- mock 서버와 브라우저/Node 클라이언트가 같은 요청 경로로 fault를 제어
- React 데모, spec, ad-hoc 스크립트가 같은 API를 재사용

## 제공 API

저수준 클라이언트 유틸:

- [src/client-v1/mock-faults.ts](../src/client-v1/mock-faults.ts)
- export: `MockFaultClient`

예시:

```ts
import { MockFaultClient, SessionClientLayer } from "serverless-socket/client-v1";

const session = new SessionClientLayer({
  url: "ws://127.0.0.1:8787/ws",
  authToken: "valid-demo-a",
  clientKind: "browser"
});

await session.connect();

const faults = new MockFaultClient(session);

await faults.set({ outboundDelayMs: 300 });
await faults.set({ dropNextPongCount: 1 });
await faults.set({
  closeOnNextRequest: {
    code: 4018,
    reason: "demo_fault_next_request_close"
  }
});

const current = await faults.get();
await faults.clear();
```

## fault profile

`outboundDelayMs`

- 현재 연결의 서버 -> 클라이언트 outbound 전송을 지연
- request/response, hook, pong 모두 같은 지연 규칙을 탐

`dropNextPongCount`

- 다음 `pong` 응답을 N회 누락
- heartbeat timeout과 자동 재연결 검증에 유용

`dropNextTailHookCount`

- 다음 `chat.tail.updated` hook을 N회 누락
- heartbeat head hint 기반 복구나 background sync 복구 검증에 유용

`closeOnNextRequest`

- 다음 business request를 처리하기 직전에 연결을 강제 종료
- in-flight request 실패, reconnect, resend 복구 검증에 유용

## React 데모

[web/src/App.tsx](../web/src/App.tsx) 의 각 클라이언트 카드에는 fault panel이 있다.

- `지연 적용`: `outboundDelayMs`
- `pong 1회 누락`: `dropNextPongCount = 1`
- `tail hook 1회 누락`: `dropNextTailHookCount = 1`
- `다음 요청 강제 close`: `closeOnNextRequest`
- `fault 초기화`: 현재 연결의 fault profile 제거

## 추천 실험

1. `pong 1회 누락`

- 기대 결과: heartbeat timeout 후 reconnect
- 확인 포인트: `connection.closed`, 새 `connectionId`, timeline 세로선

2. `tail hook 1회 누락`

- 기대 결과: 다른 클라이언트가 heartbeat head hint 또는 후속 sync로 복구
- 확인 포인트: `sync.head_hint_applied`, `sync.completed`

3. `다음 요청 강제 close`

- 기대 결과: 현재 요청 실패, reconnect, retryable 경로면 재시도
- 확인 포인트: `request.failed`, `request.retrying`, `connect.succeeded`

4. `지연 적용`

- 기대 결과: `+Nms` 증가, traffic timeline latency 변화
- 확인 포인트: message loop metric, 체감 표시 지연

## 주의

- 이 도구는 mock 서버 전용이다.
- fault profile은 현재 connection scope 기준이다.
- 재연결 후 새 connection에는 fault를 다시 주입해야 한다.
