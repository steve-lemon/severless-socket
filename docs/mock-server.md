# Mock Server

로컬 개발용 서버리스 웹소켓 mock 서버 문서.

## 목적

이 서버는 실제 서버리스 웹소켓 백엔드와 최대한 유사한 제약을 흉내 내기 위한 용도다.

용어 기준:

- `연결`: 웹소켓 물리 연결. 연결마다 `connectionId`가 새로 생긴다.
- `세션`: 인증 이후 유저가 서버와 연결된 논리 상태. 하나의 세션은 다중 연결을 가질 수 있다.
- `유저`: 인증 토큰을 제공할 수 있는 실제 사용자.
- `클라이언트`: 이 모듈을 이용해 세션과 연결을 유지하는 실행 주체. 예: 브라우저 탭.
- `인증`: 기발급된 토큰으로 세션 생성/복구를 승인받는 절차.

주요 특징:

- 고정 웹소켓 엔드포인트
- auth token 기반 세션 생성/복구
- UUID 기반 세션 생성/복구
- 기본 최대 패킷 크기 4KB
- 환경 변수 기반 패킷 크기 조절
- 큰 텍스트 응답 자동 chunk 분할
- 유휴 연결 종료 시뮬레이션
- 최대 연결 수명 시뮬레이션
- 채널 subscribe/publish
- request-response
- chunk 전송 ack/complete
- 각 메시지를 독립 요청 컨텍스트처럼 처리하는 구조
- 구조화된 comparable log 출력

## 추상화 구조

현재 mock 서버는 아래 코어 모듈을 재사용한다.

- 런타임 코어: [src/core/runtime.ts](/Users/dujung/Documents/ServerlessSocket/src/core/runtime.ts)
- 패킷 유틸: [src/core/packet.ts](/Users/dujung/Documents/ServerlessSocket/src/core/packet.ts)
- 구조화 로그: [src/core/logger.ts](/Users/dujung/Documents/ServerlessSocket/src/core/logger.ts)
- 저장소 추상화: [src/core/storage.ts](/Users/dujung/Documents/ServerlessSocket/src/core/storage.ts)
- 타입 계약: [src/core/types.ts](/Users/dujung/Documents/ServerlessSocket/src/core/types.ts)
- conformance 유틸: [src/core/conformance.ts](/Users/dujung/Documents/ServerlessSocket/src/core/conformance.ts)

엔트리 파일 [src/mock-server.ts](/Users/dujung/Documents/ServerlessSocket/src/mock-server.ts) 는 WebSocket 바인딩만 담당한다.
이 구조 덕분에 실제 서버 구현에서는 transport adapter만 바꿔 붙이고 같은 코어 로직을 재사용할 수 있다.

저장소는 기본적으로 `StorageSupportable<SessionRecord>` 계약을 사용하며, mock은 메모리형 NoSQL 구현을 사용한다.

## 실행

```bash
npm install
npm run build
npm run start:mock
```

개발 중 자동 재시작:

```bash
npm run dev
```

자동 검증:

```bash
npm run build
npm run spec
```

기본 URL:

```txt
ws://127.0.0.1:8787/ws
```

## 환경 변수

- `MOCK_SERVER_HOST`
- `MOCK_SERVER_PORT`
- `MOCK_SERVER_PATH`
- `MOCK_IDLE_TIMEOUT_MS`
- `MOCK_SESSION_LIFETIME_MS`
- `MOCK_HEARTBEAT_ACK_DELAY_MS`
- `MOCK_CLEANUP_INTERVAL_MS`
- `MOCK_MAX_PACKET_BYTES`
- `MOCK_CHUNK_PAYLOAD_BYTES`

짧은 테스트 예시:

```bash
MOCK_IDLE_TIMEOUT_MS=15000 MOCK_SESSION_LIFETIME_MS=60000 MOCK_MAX_PACKET_BYTES=8192 npm run start:mock
```

## 패킷 정책

- 최대 패킷 크기는 기본 `4096 bytes`다.
- 이 값은 `MOCK_MAX_PACKET_BYTES`로 변경할 수 있다.
- 문자열 기반 큰 응답 payload는 `MOCK_CHUNK_PAYLOAD_BYTES` 기준으로 자동 분할된다.
- 분할 가능한 큰 문자열 필드는 현재 `data`, `echoed`, `preview`, `echo`, `data.text`, `echoed.text`, `data.content`, `echoed.content`다.
- 클라이언트에서 서버로 보내는 단일 패킷이 제한을 넘으면 서버는 `error`와 함께 `packet.too_large`를 반환한다.
- 대용량 데이터 업로드는 `chunk.send` 흐름으로 보내는 것을 전제로 한다.

## 주요 프로토콜

### 1. 세션 생성

```json
{
  "type": "session.init",
  "messageId": "msg-1",
  "timestamp": 1777270000000,
  "payload": {
    "client": "browser",
    "authToken": "valid-test-token",
    "subscriptions": ["chat:lobby"]
  }
}
```

### 2. 세션 복구

```json
{
  "type": "session.resume",
  "sessionId": "existing-session-id",
  "messageId": "msg-2",
  "timestamp": 1777270001000,
  "payload": {
    "authToken": "valid-test-token",
    "subscriptions": ["chat:lobby", "doc:123"]
  }
}
```

### 3. heartbeat

```json
{
  "type": "ping",
  "sessionId": "existing-session-id",
  "messageId": "msg-3",
  "timestamp": 1777270002000,
  "payload": {}
}
```

### 4. 채널 구독

```json
{
  "type": "subscribe",
  "sessionId": "existing-session-id",
  "messageId": "msg-4",
  "payload": {
    "channel": "chat:lobby"
  }
}
```

### 5. 채널 발행

```json
{
  "type": "publish",
  "sessionId": "existing-session-id",
  "messageId": "msg-5",
  "payload": {
    "channel": "chat:lobby",
    "data": {
      "text": "hello"
    }
  }
}
```

### 6. request-response

```json
{
  "type": "request",
  "sessionId": "existing-session-id",
  "messageId": "msg-6",
  "payload": {
    "action": "echo",
    "mode": "request-response",
    "data": {
      "hello": "world"
    }
  }
}
```

큰 응답을 강제로 확인하고 싶다면 작은 요청으로 큰 텍스트를 생성하게 할 수 있다.

```json
{
  "type": "request",
  "sessionId": "existing-session-id",
  "messageId": "msg-6b",
  "payload": {
    "action": "echo-large-text",
    "mode": "request-response",
    "char": "가",
    "repeat": 2500
  }
}
```

이 경우 응답은 `response` 대신 `response.chunk` 여러 개와 `response.complete`로 나뉘어 전송될 수 있다.

### 7. chunk 전송

```json
{
  "type": "chunk.send",
  "sessionId": "existing-session-id",
  "messageId": "msg-7",
  "payload": {
    "transferId": "transfer-1",
    "chunkIndex": 0,
    "totalChunks": 3,
    "totalSize": 18,
    "data": "part-1"
  }
}
```

## 참고

- 이 mock 서버는 실제 서버리스 환경처럼 "연결은 유지되지만 처리 컨텍스트는 매 요청마다 분리"되는 구조를 의도적으로 흉내 낸다.
- 세션 저장소는 지금은 로컬 메모리지만, 구조상 외부 저장소를 둔 것처럼 분리해 두었다.
- 자동 검증 코드는 [src/mock-server.spec.ts](/Users/dujung/Documents/ServerlessSocket/src/mock-server.spec.ts)에 있다.
- conformance 검증 코드는 [src/conformance.spec.ts](/Users/dujung/Documents/ServerlessSocket/src/conformance.spec.ts)에 있다.
