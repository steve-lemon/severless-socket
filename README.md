# ServerlessSocket

서버리스 환경에 맞는 웹소켓 클라이언트 모듈을 설계하고 검증하기 위한 TypeScript 기반 프로젝트.

이 저장소의 현재 목적:

- 서버리스 친화형 웹소켓 클라이언트 SDK의 스펙 정리
- 실제 서버와 최대한 비슷하게 동작하는 mock 서버 제공
- mock 서버와 실제 서버를 같은 기준으로 비교할 수 있는 conformance 기반 마련
- 세션, 인증, 패킷 분할, 재연결, NoSQL 저장소 계약을 구현 전 단계에서 고정

## 핵심 개념

- `유저`: 인증 토큰을 제공할 수 있는 실제 사용자
- `클라이언트`: 이 모듈을 이용해 유저의 세션과 연결을 유지하는 실행 주체
- `세션`: 인증 이후 유저가 서버와 연결된 논리 상태
- `연결`: 웹소켓 물리 연결. 연결마다 새로운 `connectionId`가 생기며, 종료 후 재사용할 수 없음

이 프로젝트는 연결과 세션을 분리해서 다룹니다. 재연결은 기존 연결 재사용이 아니라, 새 연결을 만들고 기존 세션을 복구하는 흐름을 전제로 합니다.

## 현재 범위

현재 저장소에는 아래가 포함되어 있습니다.

- auth token 기반 세션 생성/복구가 가능한 mock 서버
- `4KB` 기본 패킷 제한과 자동 chunk 분할 처리
- 구조화 로그 기반 mock/real 비교 틀
- `StorageSupportable` 기반 NoSQL 스타일 저장소 추상화
- 표준 `SocketError` 기반 에러 포맷과 래핑
- 공통 시간 소스 기반 서버 시간 보정 구조
- 연결 타임아웃, handshake 타임아웃, heartbeat, 중복 messageId 제거를 포함한 신뢰성 연결 레이어
- 연결/세션 유지 레이어와 도메인 비즈니스 API 레이어를 분리한 클라이언트 구조
- 기존 세션/비즈니스 클라이언트 구현을 `client-v1`로 고정하고 `src/client`에서는 호환 facade 유지
- 채팅형 mirror sync와 scheduler 실험을 위한 `client-v2` 동기화 엔진
- `Profile.thumbnail` 대용량 인라인 데이터의 chunk upload + finalize 처리
- 연결 상태와 지표를 외부에서 수집할 수 있는 monitoring callback
- 상세 on/off가 가능한 진단 로깅과 sync scheduler 관찰 포인트
- React 기반 다중 클라이언트 mirror sync 데모 웹앱
- 시나리오 카탈로그와 자동 spec

아직 포함되지 않은 것:

- 실제 클라우드 저장소 adapter 구현
- 실제 프로덕션 서버 adapter 구현

## NPM 모듈 구조

공개 import 경로는 [docs/npm-module-design.md](docs/npm-module-design.md) 기준으로 관리합니다.

| Entry | 용도 |
| --- | --- |
| `serverless-socket` | 안정 client facade |
| `serverless-socket/client` | 현재 안정 client facade |
| `serverless-socket/client-v1` | 세션/비즈니스 호출 기준선 |
| `serverless-socket/client-v2` | 채팅 mirror sync 엔진 |
| `serverless-socket/node` | Node용 WebSocket factory |
| `serverless-socket/core` | 공통 에러/시간/저장소/packet/logger |
| `serverless-socket/domain` | 도메인 타입 |
| `serverless-socket/server` | mock/real 서버 adapter용 runtime |

## 프로젝트 구조

```txt
.
├── docs/
│   ├── conformance.md
│   ├── mock-server.md
│   ├── module-spec.md
│   ├── test-scenarios.md
│   └── todo.md
├── src/
│   ├── client/
│   │   ├── browser-compat.spec.ts
│   │   ├── browser-smoke.ts
│   │   ├── client-v1-compat.spec.ts
│   │   ├── error-handling.spec.ts
│   │   ├── node-websocket.ts
│   │   ├── profile-client.spec.ts
│   │   ├── profile-client.ts
│   │   ├── runtime.ts
│   │   ├── session-layer.spec.ts
│   │   ├── session-layer.ts
│   │   └── types.ts
│   ├── client-v1/
│   │   ├── browser-smoke.ts
│   │   ├── node-websocket.ts
│   │   ├── profile-client.ts
│   │   ├── runtime.ts
│   │   ├── session-layer.ts
│   │   └── types.ts
│   ├── client-v2/
│   │   ├── chat-sync-client.spec.ts
│   │   ├── chat-sync-client.ts
│   │   └── types.ts
│   ├── core/
│   │   ├── auth.ts
│   │   ├── business.ts
│   │   ├── config.ts
│   │   ├── conformance.ts
│   │   ├── error-codes.ts
│   │   ├── errors.ts
│   │   ├── logger.ts
│   │   ├── packet.ts
│   │   ├── runtime.ts
│   │   ├── storage.ts
│   │   ├── time.ts
│   │   └── types.ts
│   ├── domain/
│   │   └── profile.ts
│   ├── conformance.spec.ts
│   ├── mock-server.spec.ts
│   ├── mock-server.ts
│   ├── test-scenarios.spec.ts
│   └── test-scenarios.ts
├── web/
│   ├── index.html
│   └── src/
│       ├── App.tsx
│       └── styles.css
├── package.json
└── tsconfig.json
```

## 주요 파일

- [docs/module-spec.md](docs/module-spec.md)
  프로젝트의 상위 스펙, 용어, 프로토콜, 설계 원칙
- [docs/basic-requirements.md](docs/basic-requirements.md)
  이번 작업들에서 반복적으로 고정된 기본 요구사항 모음
- [docs/npm-module-design.md](docs/npm-module-design.md)
  npm entry point, export boundary, v1/v2 모듈화 기준
- [docs/ai-reference.md](docs/ai-reference.md)
  다른 AI 또는 자동화 에이전트가 이어서 작업할 때 참고할 작업 가이드
- [docs/high-level-requirements.md](docs/high-level-requirements.md)
  구현 상세와 분리된 제품 수준 요구사항과 throttle 대응 재설계 방향
- [docs/websocket-core-redesign-guide.md](docs/websocket-core-redesign-guide.md)
  재개발과 최적화 관점에서 웹소켓 코어가 반드시 지원해야 할 핵심 기능, 문제점, 성능/내구성 검증 기준
- [docs/mirror-sync-design.md](docs/mirror-sync-design.md)
  채팅형 데이터에 대한 mirror state + sync engine 기반 동기화 설계안
- [docs/react-chat-sync.md](docs/react-chat-sync.md)
  `client-v2`를 React UI에 연결하는 방법, monitor snapshot 구독 패턴, 타입 설명
- [docs/react-multi-client-demo.md](docs/react-multi-client-demo.md)
  mock 서버에 여러 React 클라이언트를 연결해 mirror sync를 관찰하는 웹앱 실행 가이드
- [docs/network-fault-injection.md](docs/network-fault-injection.md)
  mock 서버 기반 네트워크 장애 주입 도구와 실험 방법
- [docs/mock-server.md](docs/mock-server.md)
  mock 서버 동작, 실행법, 패킷 정책
- [docs/conformance.md](docs/conformance.md)
  mock 서버와 실제 서버를 어떻게 같은 기준으로 비교할지에 대한 문서
- [docs/test-scenarios.md](docs/test-scenarios.md)
  구현 기준이 되는 시나리오 기반 테스트 케이스 목록
- [docs/todo.md](docs/todo.md)
  현재 스펙을 유지하면서 이후 확장할 개선 backlog
- [src/core/runtime.ts](src/core/runtime.ts)
  mock과 실제 구현이 공유할 수 있는 서버 런타임 코어
- [src/client/session-layer.ts](src/client/session-layer.ts)
  현재 상위 API 호환을 유지하는 client facade
- [src/client/profile-client.ts](src/client/profile-client.ts)
  현재 상위 API 호환을 유지하는 비즈니스 facade
- [src/client-v1/session-layer.ts](src/client-v1/session-layer.ts)
  기존 세션/연결 유지 구현을 고정한 `client-v1` 기준 버전
- [src/client-v1/profile-client.ts](src/client-v1/profile-client.ts)
  기존 `getProfile` / `setProfile` 비즈니스 구현의 `client-v1` 기준 버전
- [src/client-v2/chat-sync-client.ts](src/client-v2/chat-sync-client.ts)
  채팅형 mirror sync, scheduler, room monitor snapshot을 제공하는 `client-v2` 엔진
- [src/client-v2/types.ts](src/client-v2/types.ts)
  `client-v2`의 room snapshot, monitor snapshot, sync event/metric 타입 정의
- [src/client/browser-smoke.ts](src/client/browser-smoke.ts)
  현재 facade를 통과해 표준 브라우저 동작을 확인하는 smoke 엔트리
- [src/core/storage.ts](src/core/storage.ts)
  `Model`, `StorageSupportable`, 메모리형 NoSQL 저장소 구현
- [src/core/errors.ts](src/core/errors.ts)
  표준 에러 메시지 포맷과 `SocketError` 래퍼
- [src/core/error-codes.ts](src/core/error-codes.ts)
  `statusCode`, `nameCode`, `retryable`, 후속 조치의 source of truth 역할을 하는 에러 코드 테이블
- [src/core/time.ts](src/core/time.ts)
  `nowMs()` 기반 공통 시간 소스와 서버 시간 오프셋 동기화 유틸
- [src/mock-server.ts](src/mock-server.ts)
  WebSocket 기반 mock 서버 엔트리포인트
- [web/src/App.tsx](web/src/App.tsx)
  여러 `SessionClientLayer` / `ChatSyncClientV2` 인스턴스를 실행하는 React 데모 화면

## 저장소 계약

서버 저장은 기본적으로 NoSQL 스타일 문서 저장을 전제로 하며, 아래 계약을 공유합니다.

```ts
export interface Model {
  id?: string;
  type?: string;
}

export interface StorageSupportable<T extends Model> {
  get(id: string, throwable?: boolean): Promise<T>;
  set(id: string, model: T): Promise<T>;
  bodyToModel(body: Partial<T>, throwable?: boolean): T;
}
```

현재 mock 구현은 메모리 기반 `SessionStorageSupport`를 사용하고, 실제 서버는 같은 인터페이스를 구현하는 저장소 adapter로 교체하는 구조입니다.

## 시간과 에러 규칙

- 런타임 코드에서는 직접 `Date.now()`를 사용하지 않고 [src/core/time.ts](src/core/time.ts)의 `nowMs()`를 사용합니다.
- 브라우저 클라이언트는 서버 메시지의 `serverTime`을 받으면 로컬 오프셋을 보정할 수 있습니다.
- `SocketError`는 [src/core/error-codes.ts](src/core/error-codes.ts)의 코드 테이블을 기준으로 생성됩니다.
- 표준 에러 메시지 포맷은 항상 `4XX SOME_CODE - message @func()` 형식입니다.

## 모니터링

- `SessionLayerOptions`는 `onEvent(event)`와 `onMetric(metric)` callback을 지원합니다.
- `SessionLayerOptions.logger(entry)`와 `ChatSyncClientOptions.logger(entry)`로 진단 로그를 받을 수 있습니다.
- `detailedLogging=false`이면 `debug` 로그는 억제되고, `info/warn/error`는 계속 남길 수 있습니다.
- `client-v1`은 연결/세션 안정성 중심 레이어이고, `client-v2`는 채팅 sync 상태를 UI에 노출하는 실험 레이어입니다.
- `ChatSyncClientV2`는 `onMonitorUpdate()`와 `getMonitorSnapshot()`을 통해 동기화 엔진의 현재 상태를
  실시간으로 받을 수 있어 React 같은 UI에서 바로 state로 바인딩하기 쉽습니다.
- 주요 이벤트 예시:
  `connect.started`, `connect.succeeded`, `handshake.started`, `request.retrying`, `heartbeat.timeout`, `chunk.upload.completed`
- 주요 지표 예시:
  `connect.latency_ms`, `handshake.latency_ms`, `request.duration_ms`, `request.retry_count`, `duplicate_message_count`, `chunk.upload.duration_ms`
- 채팅 sync 레이어는 `message.loop.pending_visible_ms`, `message.loop.confirmed_visible_ms`를 통해
  전송 시작 후 내 화면에 pending/confirmed 상태로 보일 때까지의 루프 시간을 측정할 수 있습니다.
- monitor snapshot에는 `queueDepth`, `activeSyncs`, `roomsNeedingSync`, `pendingOutboundMessages`, room별 `needsSync` / `syncBackoffUntil` 등이 포함됩니다.
- 주요 진단 로그 예시:
  `handshake.sent`, `request.failed`, `message.duplicate_ignored`, `sync.deferred_by_freshness_budget`, `sync.backoff_scheduled`, `scheduler.selected_room`

## 실행

의존성 설치:

```bash
npm install
```

타입 체크:

```bash
npm run check
```

빌드:

```bash
npm run build
```

mock 서버 실행:

```bash
npm run start:mock
```

개발 모드:

```bash
npm run dev
```

React 다중 클라이언트 데모:

```bash
npm run start:mock
npm run web:dev
```

브라우저에서 `http://127.0.0.1:5173`으로 접속합니다.

전체 spec 실행:

```bash
npm run spec
```

## 검증 전략

이 프로젝트는 문서와 코드 둘 다 검증 대상으로 봅니다.

- 구현 규칙: [docs/module-spec.md](docs/module-spec.md)
- 시나리오 기준: [src/test-scenarios.ts](src/test-scenarios.ts)
- 시나리오 카탈로그 검증: [src/test-scenarios.spec.ts](src/test-scenarios.spec.ts)
- mock 서버 통합 검증: [src/mock-server.spec.ts](src/mock-server.spec.ts)
- 클라이언트 비즈니스/세션 레이어 검증: [src/client/profile-client.spec.ts](src/client/profile-client.spec.ts)
- client facade와 `client-v1` export 정합성 검증: [src/client/client-v1-compat.spec.ts](src/client/client-v1-compat.spec.ts)
- 브라우저 번들 호환성 검증: [src/client/browser-compat.spec.ts](src/client/browser-compat.spec.ts)
- conformance 검증: [src/conformance.spec.ts](src/conformance.spec.ts)
- 저장소 계약 검증: [src/core/storage.spec.ts](src/core/storage.spec.ts)
- 에러 포맷/래퍼 검증: [src/core/errors.spec.ts](src/core/errors.spec.ts)
- 공통 시간 보정 검증: [src/core/time.spec.ts](src/core/time.spec.ts)
- 클라이언트 에러 해석 검증: [src/client/error-handling.spec.ts](src/client/error-handling.spec.ts)
- 연결 신뢰성 검증: [src/client/session-layer.spec.ts](src/client/session-layer.spec.ts)

## conformance 방향

mock 서버와 실제 서버는 같은 시나리오와 같은 로그 계약으로 비교합니다.

- 공통 프로토콜
- 공통 이벤트/에러 의미
- 공통 구조화 로그 스키마 `serverless-socket-log/v1`
- 공통 시나리오 spec

실제 서버 endpoint가 준비되면 `REAL_SERVER_URL`을 지정해서 opt-in 비교가 가능합니다.

```bash
REAL_SERVER_URL=wss://example.com/ws npm run spec
```

브라우저 smoke 페이지는 [public/browser-compat.html](public/browser-compat.html) 에서 확인할 수 있습니다.

## TODO

추가 개선 후보는 [docs/todo.md](docs/todo.md) 에 정리합니다.

## 다음 추천 단계

1. 실제 클라이언트 SDK 골격 추가
2. `StorageSupportable<SessionRecord>`용 실제 NoSQL adapter 초안 추가
3. `AUTH-003`, `CONN-003`, `PACK-004`, `RELY-003` 시나리오를 실제 spec로 확장
4. 실제 서버 adapter와 mock 서버를 같은 conformance suite로 비교
