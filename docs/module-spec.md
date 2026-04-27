# ServerlessSocket Client Module Spec

## 1. 목표

이 문서는 서버리스 환경과 호환되는 웹소켓 클라이언트 공용 모듈의 초기 스펙을 정의한다.

모듈의 목적:

- TypeScript 기반의 Node.js/Browser 호환 클라이언트 SDK 제공
- 서버리스 웹소켓 서버와 안정적으로 통신할 수 있는 연결 관리 계층 제공
- 실시간 채팅, 협업 채널, 대용량 데이터 분할 전송 등 공용 통신 기능 제공

비목표:

- 서버 구현체 자체 제공
- 특정 프레임워크 전용 바인딩 제공
- UI 컴포넌트 제공

## 2. 배경과 제약

서버는 AWS Lambda와 유사한 서버리스 환경을 전제로 한다.

핵심 제약:

- 요청 컨텍스트는 완전히 분리된다.
- 서버 측 프로세스 메모리는 영속 저장소가 아니며, 재사용 가능하더라도 신뢰할 수 없다.
- 웹소켓 연결은 최대 약 2시간까지 유지될 수 있다.
- 5분 이상 유휴 상태이면 연결이 끊길 수 있다.
- 접속 주소는 고정되어 있지만, 논리 세션은 별도 UUID로 관리해야 한다.

이 제약 때문에 클라이언트는 단순한 "소켓 래퍼"가 아니라 다음 책임을 가져야 한다.

- 세션 식별자 유지
- 재연결 후 세션 복구 절차 수행
- keepalive 전송
- 메시지 재전송 판단
- 대용량 데이터 chunk 전송 관리

## 3. 제품 범위

이 모듈은 "서버리스 친화형 웹소켓 클라이언트 전송 계층"이다.

제공 범위:

- 연결 수립 및 종료
- 세션 생성/복구
- 자동 재연결
- heartbeat/keepalive
- 요청-응답형 메시징
- pub/sub 스타일 채널 메시징
- 대용량 데이터 chunk 전송
- 신뢰성 옵션(ack, timeout, retry)
- 브라우저/Node 런타임 추상화

제외 범위:

- 인증 서버 구현
- 영속 저장소 구현
- 서버 라우팅 구현
- 앱 도메인 스키마 자체 정의

## 4. 설계 원칙

1. 서버리스 제약을 우회하지 말고 전제로 설계한다.
2. 연결과 세션을 분리한다.
3. 메시지는 가능한 한 idempotent 하게 다룬다.
4. 재연결은 기본 동작이어야 한다.
5. 브라우저와 Node 환경에서 동일한 상위 API를 제공한다.
6. 전송 프로토콜은 JSON 기본, 필요 시 바이너리 확장을 허용한다.
7. 애플리케이션이 신뢰성 수준을 선택할 수 있게 한다.
8. 연결 유지 책임과 비즈니스 호출 책임을 분리한다.

## 5. 용어 정리

### 5.1 연결

`연결(connection)`은 클라이언트가 웹소켓으로 서버와 연결에 성공한 상태를 말한다.

특징:

- 연결은 웹소켓 레벨의 물리 연결이다.
- 연결마다 새로운 고유 `connectionId`가 부여된다.
- 연결은 1회성 자원이며, 한 번 종료되면 재사용할 수 없다.
- 네트워크 상태, idle timeout, 최대 연결 수명 등에 따라 종료될 수 있다.
- 하나의 세션은 시간 흐름에 따라 여러 연결을 가질 수 있다.

### 5.2 세션

`세션(session)`은 유저가 서버와 연결되어 있는 논리 상태를 말한다.

특징:

- 세션은 연결보다 상위 개념이다.
- 세션은 초기 인증 절차를 거쳐 생성 또는 복구된다.
- 세션은 하나의 연결 생명주기보다 길 수 있다.
- 재연결 시 같은 세션 ID를 재사용할 수 있다.
- 하나의 세션은 다중 연결을 가질 수 있다.
- 다중 연결 예시는 메인 연결과 백업 연결이다.

### 5.3 유저

`유저(user)`는 서비스의 실제 사용자다.

특징:

- 유저는 로그인 등으로 인증 정보를 보유할 수 있다.
- 유저는 기발급된 인증 토큰을 클라이언트에 제공할 수 있다.
- 하나의 유저는 여러 클라이언트를 동시에 사용할 수 있다.

### 5.4 클라이언트

`클라이언트(client)`는 이 모듈을 이용해 유저의 세션과 연결을 유지하는 실행 주체다.

예시:

- 브라우저 탭
- Node.js 프로세스
- Electron 렌더러

특징:

- 하나의 유저는 여러 클라이언트를 가질 수 있다.
- 하나의 클라이언트는 필요 시 메인/백업 연결을 동시에 유지할 수 있다.
- 클라이언트는 연결 복구, heartbeat, 패킷 분할 전송 등을 담당한다.

### 5.5 인증

`인증(authentication)`은 이미 발급된 토큰을 사용해 세션 생성을 승인받는 절차다.

특징:

- 인증 체계 전체는 토큰 발급과 토큰 검증으로 구성될 수 있다.
- 이 모듈의 범위에서는 새 토큰 발급이 아니라, 기발급된 토큰으로 연결을 인증한다.
- 인증 성공 후 세션이 생성되거나 기존 세션이 복구된다.
- 인증 토큰과 세션 ID는 서로 다른 개념이다.

### 5.5.1 관계 모델

기본 관계는 아래처럼 정의한다.

- 하나의 `유저`는 여러 `클라이언트`를 가질 수 있다.
- 하나의 `클라이언트`는 하나 이상의 `연결`을 가질 수 있다.
- 하나의 `세션`은 하나 이상의 `연결`을 가질 수 있다.
- 하나의 `연결`은 정확히 하나의 활성 `세션`에만 속한다.
- 하나의 `세션`은 정확히 하나의 `유저`에 귀속된다.

이 관계는 아래 구현 정책으로 이어진다.

- 연결 단절은 곧바로 세션 단절을 의미하지 않는다.
- 세션 만료 또는 인증 실패는 연결 재시도와 별개의 상태로 다뤄야 한다.
- 같은 세션에 다중 연결이 존재할 때는 각 연결의 역할이 명확해야 한다.

### 5.6 Message Envelope

모든 송수신 메시지는 공통 envelope 구조를 사용한다.

예시 필드:

- `type`: 메시지 종류
- `sessionId`: 논리 세션 ID
- `messageId`: 메시지 고유 ID
- `requestId`: 요청-응답 상관관계 ID
- `channel`: 채널 이름
- `timestamp`: 클라이언트 생성 시각
- `payload`: 실제 데이터
- `meta`: 확장 메타데이터

### 5.7 Delivery Mode

모듈은 최소 3가지 전송 모드를 제공한다.

- `fire-and-forget`: 전송만 수행
- `ack-required`: 수신 확인 필요
- `request-response`: 응답까지 대기

## 6. 기능 요구사항

### 6.1 연결 관리

- 고정 웹소켓 엔드포인트로 연결할 수 있어야 한다.
- 초기 연결 후 인증을 수행하고 세션 생성 또는 기존 세션 복구를 시도할 수 있어야 한다.
- 연결 상태 이벤트를 제공해야 한다.
- 연결 수립 timeout과 handshake timeout을 별도로 관리할 수 있어야 한다.
- 재연결 백오프 정책을 제공해야 한다.
- 최대 연결 수명에 대비해 proactive reconnect 옵션을 제공해야 한다.
- 종료된 연결 인스턴스는 다시 열지 않고, 항상 새 연결 인스턴스를 생성해야 한다.

### 6.1.1 다중 연결 정책

- 하나의 클라이언트는 동일 세션에 대해 `primary`와 `standby` 연결 역할을 가질 수 있어야 한다.
- 쓰기 권한은 기본적으로 `primary` 연결에만 부여하는 것을 기본 정책으로 한다.
- `standby` 연결은 health check, 빠른 failover, 재연결 준비 용도로 사용할 수 있어야 한다.
- `primary` 장애 시 `standby` 승격 절차가 결정적이어야 한다.
- split-brain 방지를 위해 동시에 둘 이상의 `primary`가 존재하지 않도록 해야 한다.

### 6.2 세션 관리

- 세션 ID는 UUID 문자열이어야 한다.
- 세션은 인증 성공 이후 생성 또는 복구되어야 한다.
- 기본적으로 클라이언트가 세션 ID를 생성하거나, 서버 정책에 따라 서버가 발급할 수 있어야 한다.
- 사용자는 세션 ID 저장소를 주입할 수 있어야 한다.
- 브라우저에서는 메모리/LocalStorage/SessionStorage 전략을 선택 가능해야 한다.
- Node에서는 메모리/파일/사용자 정의 저장소 전략을 선택 가능해야 한다.
- 하나의 세션에 다중 연결을 매핑할 수 있는 확장 가능성을 고려해야 한다.

### 6.2.1 인증 관리

- 클라이언트는 기발급된 인증 토큰을 세션 생성/복구 요청에 포함할 수 있어야 한다.
- 인증 토큰 갱신 전략은 주입 가능해야 한다.
- 인증 실패와 세션 만료는 구분 가능한 에러/이벤트로 노출되어야 한다.
- 세션 복구 시에도 인증은 다시 검증될 수 있어야 한다.
- 세션은 반드시 인증된 유저와 연결되어야 하며, 다른 유저 토큰으로의 세션 탈취는 거절되어야 한다.

### 6.3 Keepalive

- idle disconnect 회피를 위해 heartbeat를 주기적으로 보낸다.
- 기본 heartbeat 주기는 60~120초 범위를 권장한다.
- heartbeat timeout을 통해 dead connection 감지를 수행해야 한다.
- pong 미수신 시 stale connection으로 판단하고 연결을 종료한 뒤 새 연결 생성 경로로 복구해야 한다.

### 6.4 메시징

- JSON 직렬화 메시지를 기본 지원한다.
- 필요 시 `ArrayBuffer`, `Uint8Array`, `Buffer` 기반 바이너리 전송 확장 지점을 제공한다.
- 메시지마다 고유 `messageId`를 부여할 수 있어야 한다.
- 요청-응답 패턴을 위해 `requestId`를 지원해야 한다.
- 기본 최대 패킷 크기는 `4KB`로 두고, 환경 설정으로 조정 가능해야 한다.
- 큰 텍스트 데이터는 클라이언트가 자동으로 chunk 단위로 분할 전송할 수 있어야 한다.

### 6.4.2 비즈니스 API 레이어

- 최종 사용자에게 노출되는 상위 API는 `getProfile()` / `setProfile()` 같은 비즈니스 함수 형태를 우선해야 한다.
- 비즈니스 API 레이어는 연결 생성, 세션 복구, heartbeat, retry, chunk upload 같은 전송 상세를 직접 다루지 않아야 한다.
- 연결 레이어는 비즈니스 호출이 자연스럽게 동작하도록 request-response, hook 수신, recovery를 내부에서 처리해야 한다.
- 서버가 보내는 비즈니스 push 메시지는 비즈니스 API 레이어에서 `onHook()` 같은 listener 인터페이스로 소비할 수 있어야 한다.
- 새로운 도메인 API를 추가할 때도 연결 레이어를 수정하지 않고 상위 비즈니스 레이어만 확장할 수 있는 구조를 권장한다.

### 6.4.1 패킷 크기 계산 규칙

- 패킷 크기는 직렬화 이후 실제 전송되는 바이트 길이 기준으로 계산해야 한다.
- `payload`뿐 아니라 `type`, `messageId`, `requestId`, `meta` 오버헤드도 크기 계산에 포함해야 한다.
- UTF-8 멀티바이트 문자는 문자 수가 아니라 실제 바이트 수 기준으로 계산해야 한다.
- `maxPacketBytes`와 `chunkPayloadBytes`는 서로 다른 값이며, 후자는 전자보다 충분히 작아야 한다.
- 바이너리 전송이 도입되면 텍스트 프레임과 동일한 예산 규칙을 적용하되, 인코딩 차이는 별도로 문서화해야 한다.

### 6.5 신뢰성

- 메시지 timeout을 설정할 수 있어야 한다.
- ack 기반 재시도 정책을 선택적으로 활성화할 수 있어야 한다.
- 재연결 중 보류 메시지 큐를 유지할 수 있어야 한다.
- 중복 전송 가능성을 고려하여 dedupe 키 사용을 지원해야 한다.
- 수신한 `messageId`에 대한 최근 중복 제거 캐시를 유지해서 hook/response 중복 전달을 억제할 수 있어야 한다.
- 비정상 연결 종료 시 in-flight request는 무한 대기시키지 말고 명시적 연결 종료 에러로 정리해야 한다.

### 6.5.1 순서와 중복 규칙

- 기본 보장 수준은 `at-least-once`다.
- 같은 `requestId` 또는 `messageId`의 중복 수신은 허용될 수 있다.
- 클라이언트는 dedupe key가 있으면 이를 우선 사용하고, 없으면 `messageId` 기준 중복 제거를 시도할 수 있어야 한다.
- 같은 채널 내 메시지 순서는 단일 연결 기준에서만 약하게 기대할 수 있으며, 재연결 또는 다중 연결 전환 시 전역 순서는 보장하지 않는다.

### 6.6 채널/구독

- 공용 채널에 subscribe/unsubscribe 할 수 있어야 한다.
- 재연결 후 기존 구독 목록을 자동 복원할 수 있어야 한다.
- 채널 메시지와 direct response를 구분할 수 있어야 한다.

### 6.7 대용량 데이터 분할 전송

- 큰 payload를 chunk 단위로 분할 전송할 수 있어야 한다.
- chunk 순서, 전체 크기, 전송 세션 ID를 메타데이터로 포함해야 한다.
- 수신 측은 chunk 재조립 가능해야 한다.
- chunk별 ack 또는 전체 전송 완료 ack 전략을 지원할 수 있어야 한다.

### 6.7.2 업로드 후 finalize 패턴

- 대용량 인라인 필드 예시로 `Profile.thumbnail.data` 같은 값은 request 본문에 직접 싣지 않고 chunk upload 후 finalize 요청으로 처리할 수 있어야 한다.
- 각 chunk 업로드는 간단한 `ack`만 반환해도 된다.
- 서버는 업로드 중인 chunk를 임시 파일 또는 동등한 임시 저장소에 보관할 수 있어야 한다.
- 클라이언트는 모든 chunk ack 이후 finalize 요청을 보내고, 서버는 이전에 수신한 chunk를 조립해 완전한 도메인 객체를 만들어야 한다.
- finalize 응답은 완성된 도메인 객체와 함께 수신된 임시 파일 메타데이터를 포함할 수 있어야 한다.

### 6.7.1 chunk 무결성 규칙

- 모든 chunk는 `transferId`로 같은 전송 묶음에 속해야 한다.
- `chunkIndex`는 `0`부터 시작하는 연속 정수여야 한다.
- `totalChunks`와 `totalSize`는 모든 chunk에서 동일해야 한다.
- 수신 측은 out-of-order chunk를 허용하되, 중복 chunk는 안전하게 무시하거나 덮어쓸 수 있어야 한다.
- 전체 재조립 완료 후 checksum 검증을 지원해야 한다.
- 전송이 일정 시간 안에 완료되지 않으면 transfer timeout으로 정리해야 한다.

## 7. 비기능 요구사항

### 7.1 런타임 호환성

- ESM 우선 배포
- 필요 시 CJS 호환 번들 제공 검토
- Browser와 Node 18+ 호환 목표

### 7.2 타입 안정성

- 공개 API는 TypeScript 타입을 완전 제공해야 한다.
- 이벤트 payload와 메시지 payload에 제네릭을 사용할 수 있어야 한다.

### 7.3 확장성

- serializer/deserializer 교체 가능
- storage adapter 교체 가능
- retry strategy 교체 가능
- logger 주입 가능

### 7.4 관찰 가능성

- debug/info/warn/error 수준 로깅 훅 제공
- 상세 진단 로그는 설정으로 on/off 가능해야 하며, 최소 `debug` 억제를 지원해야 한다.
- `info/warn/error` 수준 로그는 상세 로그 비활성화 상태에서도 문제 원인 추적에 필요한 범위로 유지하는 것을 권장한다.
- 연결 상태 변경 이벤트 제공
- 메시지 송수신 메트릭 훅 제공
- 채팅형 비즈니스 레이어에서는 `sendMessage()` 시작부터 로컬 화면에 pending/confirmed 상태로 반영될 때까지의 루프 시간을 측정할 수 있어야 한다.
- 동기화 엔진은 UI 프레임워크가 쉽게 구독할 수 있도록 집계 스냅샷 기반 모니터링 callback을 제공하는 것을 권장한다.
- 모니터링 스냅샷은 최소 `queueDepth`, `activeSyncs`, `roomsNeedingSync`, `pendingOutboundMessages`, room별 `needsSync`와 `syncBackoffUntil`을 포함하는 것이 좋다.
- 로그 항목은 최소 `source`, `level`, `event`, `at`, `connectionId`, `sessionId`, `requestId` 또는 `roomId`, `details`를 담을 수 있어야 한다.
- 중요 로그 포인트는 최소 연결 시작/성공/실패, handshake 송신/완료/실패, request 시작/성공/실패/재시도, heartbeat timeout, duplicate 무시, chunk upload 진행/완료/실패, sync enqueue/start/complete/fail/backoff/scheduler 선택을 포함하는 것을 권장한다.

### 7.5 시간 동기화

- 런타임 구현은 직접 `Date.now()`를 호출하지 않고 공통 시간 공급자 함수를 사용해야 한다.
- 기본 시간 공급자는 `nowMs()` 형태로 정의하고, 필요 시 서버 기준 오프셋을 반영할 수 있어야 한다.
- 클라이언트는 서버가 전달한 `serverTime`을 이용해 로컬 시간을 보정할 수 있어야 한다.
- timeout, heartbeat, packet timestamp, session timestamp 계산은 모두 같은 시간 공급자를 기준으로 해야 한다.

## 8. 상위 아키텍처

권장 내부 구성:

1. `Transport Layer`
   웹소켓 송수신, 런타임별 소켓 생성 추상화 담당
2. `Session Manager`
   세션 ID 생성, 저장, 복구 담당
3. `Connection Manager`
   연결 상태, 재연결, heartbeat 담당
4. `Message Router`
   요청-응답, 이벤트, 채널 메시지 디스패치 담당
5. `Reliability Layer`
   ack, timeout, retry, pending queue 담당
6. `Chunk Transfer Manager`
   대용량 데이터 분할/재조립 담당
7. `Storage Adapter Layer`
   NoSQL 기반 `StorageSupportable` 구현체를 통해 세션/메타데이터 저장 담당
8. `Business API Layer`
   `getProfile()` / `setProfile()` 같은 도메인별 비동기 API와 hook listener를 제공하고, 하위 연결 레이어를 조합해 사용

### 8.0 레이어 분리 원칙

이 모듈은 최소한 아래 두 레이어를 분리하는 것을 핵심 구조로 본다.

- `Connection / Session Layer`
  웹소켓 연결, 인증, 세션 생성/복구, heartbeat, timeout, retry, chunk 전송, dedupe, monitoring, diagnostic logging 담당
- `Business API Layer`
  도메인별 함수형 API와 hook listener 제공 담당

분리 규칙:

- 비즈니스 레이어는 가능한 한 단순한 비동기 함수 호출처럼 보여야 한다.
- 연결 레이어는 네트워크 불안정성과 서버리스 제약을 흡수하는 공통 기반이어야 한다.
- 도메인 확장은 우선 비즈니스 레이어에서 해결하고, 연결 레이어 변경은 공통 전송 요구가 생길 때만 수행한다.
- 테스트도 연결 레이어 spec과 비즈니스 레이어 spec을 구분해 유지하는 것을 권장한다.

### 8.1 저장소 계약

서버 저장소는 기본적으로 NoSQL 스타일 문서 저장소를 전제로 한다.

공통 계약:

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

설계 규칙:

- mock과 실제 구현은 같은 `StorageSupportable` 계약을 사용해야 한다.
- mock은 메모리 기반 NoSQL adapter를 사용한다.
- 실제 서버는 DynamoDB, DocumentDB, Firestore 등 문서형 저장소 adapter로 교체 가능해야 한다.
- 세션 TTL 정리 정책은 저장소 TTL 기능 또는 별도 배치 정책으로 위임할 수 있어야 한다.
- 저장 모델은 직렬화 가능한 평면 구조를 우선하고, 런타임 객체(`Set` 등)는 저장 전 변환해야 한다.

## 9. 공개 API 초안

```ts
export interface ServerlessSocketOptions {
  url: string;
  sessionId?: string;
  sessionStore?: SessionStore;
  protocols?: string | string[];
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  reconnect?: boolean;
  reconnectBackoff?: BackoffStrategy;
  maxPendingMessages?: number;
  serializer?: Serializer;
  logger?: Logger;
}

export interface ServerlessSocketClient {
  connect(): Promise<void>;
  disconnect(code?: number, reason?: string): Promise<void>;
  send<TPayload>(type: string, payload: TPayload, options?: SendOptions): Promise<SendResult>;
  request<TReq, TRes>(type: string, payload: TReq, options?: RequestOptions): Promise<TRes>;
  subscribe(channel: string): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  publish<TPayload>(channel: string, payload: TPayload, options?: PublishOptions): Promise<void>;
  sendChunked<TPayload>(type: string, payload: TPayload, options?: ChunkedSendOptions): Promise<ChunkTransferResult>;
  on(event: ClientEvent, handler: EventHandler): Unsubscribe;
  getState(): ConnectionState;
  getSessionId(): string | undefined;
}

export interface ProfileServiceClient {
  getProfile(id: string): Promise<Profile>;
  setProfile(id: string, updates?: Partial<Profile>): Promise<Profile>;
  onHook(handler: (hook: BusinessHook<Profile>) => void): Unsubscribe;
}
```

## 10. 이벤트 모델 초안

지원 권장 이벤트:

- `connecting`
- `connected`
- `session:created`
- `session:restored`
- `reconnecting`
- `reconnected`
- `disconnected`
- `heartbeat:sent`
- `heartbeat:timeout`
- `message:received`
- `message:ack`
- `message:retry`
- `chunk:progress`
- `auth:failed`
- `session:expired`
- `connection:role-changed`
- `transfer:completed`
- `transfer:failed`
- `error`

이벤트는 최소한 아래 정보를 함께 노출하는 것이 좋다.

- `connectionId`
- `sessionId`
- `clientInstanceId`
- `requestId` 또는 `messageId`
- `cause` 또는 `reason`

## 11. 프로토콜 초안

### 11.1 연결 직후 핸드셰이크

클라이언트는 연결 직후 인증 정보를 포함하여 다음 중 하나를 전송한다.

- `session.init`
- `session.resume`

예시:

```json
{
  "type": "session.resume",
  "sessionId": "550e8400-e29b-41d4-a716-446655440000",
  "messageId": "msg-001",
  "timestamp": 1777270000000,
  "payload": {
    "client": "browser",
    "version": "0.1.0",
    "authToken": "issued-token",
    "subscriptions": ["chat:lobby", "doc:123"]
  }
}
```

서버 응답 예시:

```json
{
  "type": "session.resumed",
  "sessionId": "550e8400-e29b-41d4-a716-446655440000",
  "messageId": "msg-002",
  "timestamp": 1777270000100,
  "payload": {
    "resumed": true,
    "expiresInMs": 7200000,
    "serverTime": 1777270000100
  }
}
```

인증 실패 예시:

```json
{
  "type": "auth.rejected",
  "messageId": "msg-002a",
  "requestId": "msg-001",
  "timestamp": 1777270000101,
  "payload": {
    "code": "401",
    "name": "AUTH_REJECTED",
    "message": "401 AUTH_REJECTED - Invalid token @handleSessionInit()",
    "retryable": false
  }
}
```

### 11.2 Heartbeat

```json
{
  "type": "ping",
  "sessionId": "550e8400-e29b-41d4-a716-446655440000",
  "messageId": "msg-003",
  "timestamp": 1777270005000,
  "payload": {}
}
```

응답:

```json
{
  "type": "pong",
  "sessionId": "550e8400-e29b-41d4-a716-446655440000",
  "messageId": "msg-004",
  "requestId": "msg-003",
  "timestamp": 1777270005050,
  "payload": {
    "serverTime": 1777270005050
  }
}
```

### 11.3 Chunk 전송

메타데이터 권장 필드:

- `transferId`
- `chunkIndex`
- `totalChunks`
- `chunkSize`
- `totalSize`
- `checksum` 옵션

### 11.4 연결 종료와 close code 정책

권장 close code 예시:

- `4000`: idle timeout
- `4001`: max connection lifetime
- `4002`: auth failed
- `4003`: session expired
- `4004`: protocol violation
- `4005`: server overload or maintenance

클라이언트는 close code에 따라 재연결 가능 여부를 분기할 수 있어야 한다.

## 12. 서버리스 환경에서의 중요 결정

### 12.1 서버 메모리를 신뢰하지 않는다

문제:

- Lambda 재사용 인스턴스의 핫메모리는 캐시로 쓸 수 있지만 영속적이지 않다.
- 어떤 요청이 어떤 인스턴스로 갈지 예측할 수 없다.

결론:

- 세션 상태의 기준 저장소는 외부 공유 저장소여야 한다.
- 클라이언트는 재연결 시 항상 인증 가능한 세션 복구 핸드셰이크를 수행해야 한다.

### 12.2 재연결은 예외가 아니라 정상 흐름이다

문제:

- 2시간 제한과 5분 idle 가능성 때문에 연결 단절은 정상 사건이다.

결론:

- SDK는 연결 단절을 "장애"가 아니라 "복구 가능한 상태 전이"로 다뤄야 한다.
- 재연결은 기존 연결 재사용이 아니라, 새 연결 생성 후 세션 복구 절차를 수행하는 흐름이어야 한다.

### 12.3 Exactly-once 대신 at-least-once + dedupe 지향

문제:

- 서버리스 환경에서 완전한 exactly-once 보장은 비용과 복잡도가 매우 크다.

결론:

- 기본 모델은 at-least-once 전달을 기준으로 한다.
- `messageId` 또는 dedupe key 기반 중복 제거를 지원한다.

## 13. 권장 기본값

- heartbeat interval: `90_000ms`
- heartbeat timeout: `15_000ms`
- reconnect backoff: exponential with jitter
- max reconnect delay: `30_000ms`
- request timeout: `10_000ms`
- proactive reconnect: 연결 후 `105분` 전후
- max packet size: 기본 `4096 bytes`
- max chunk size: 초기값 `64KB` 또는 인프라 제한에 맞춘 설정값

## 14. 에러 모델 초안

대표 에러 분류:

- `AuthRejectedError`
- `ConnectionClosedError`
- `ReconnectFailedError`
- `HeartbeatTimeoutError`
- `SessionExpiredError`
- `SessionResumeError`
- `RequestTimeoutError`
- `AckTimeoutError`
- `ChunkTransferError`
- `SerializationError`
- `ProtocolViolationError`

### 14.1 표준 에러 메시지 포맷

모든 표준 에러 메시지는 아래 형식을 따라야 한다.

```txt
4XX SOME_CODE - message @func()
```

예시:

```txt
413 PACKET_TOO_LARGE - Packet size 8192 bytes exceeds max 4096 bytes. @handleIncoming()
401 AUTH_REJECTED - auth.invalid_token @handleSessionInit()
410 SESSION_EXPIRED - Session is missing or expired. @requireSession()
```

규칙:

- 앞의 3자리 숫자는 HTTP 호환성을 고려한 상태 코드를 사용한다.
- 두 번째 토큰은 문서화 가능한 고정 이름 코드다.
- 세 번째 구간은 사람이 읽을 수 있는 설명이다.
- 마지막의 `@func()`는 에러가 표준화된 발생 지점을 나타낸다.

### 14.2 SocketError 래퍼

클라이언트와 서버는 공통 `SocketError` 래퍼를 사용해야 한다.

목적:

- 내부 에러를 표준 형식으로 감싼다.
- wire payload와 runtime error를 같은 모델로 다룬다.
- 재시도 가능 여부와 후속 조치를 일관되게 표현한다.
- `statusCode`와 `nameCode`는 에러 코드 테이블에서 결정되고, 생성 시에는 임의로 분리 입력하지 않는다.

생성 규칙:

- `SocketError`는 `nameCode` 하나를 기준으로 생성한다.
- `statusCode`, `retryable`, 기본 메시지, 후속 조치는 코드 테이블에서 자동 해석한다.
- 생성 시 선택 입력은 상세 메시지와 함수 이름, 그리고 선택적 `cause`/`details` 정도로 제한한다.

권장 wire 필드:

- `code`
- `name`
- `message`
- `retryable`
- `details`

### 14.3 에러 이후 요구되는 동작

에러는 발생 후 클라이언트가 무엇을 해야 하는지도 함께 정의해야 한다.

예시 정책:

- `401 AUTH_REJECTED`
  클라이언트는 자동 재시도하지 말고 토큰 갱신 또는 재로그인을 요구해야 한다.
- `410 SESSION_EXPIRED`
  클라이언트는 기존 세션을 폐기하고 새 세션 생성 또는 fail-fast 정책을 따라야 한다.
- `413 PACKET_TOO_LARGE`
  클라이언트는 payload를 줄이거나 chunk 전송 경로를 사용해야 한다.
- `408 REQUEST_TIMEOUT`
  클라이언트는 retry policy에 따라 재시도 가능하다.
- `400 PROTOCOL_INVALID_JSON`
  클라이언트는 잘못된 요청 생성 버그로 간주하고 fail-fast 하는 것이 맞다.

문서화 요구사항:

- 각 에러는 숫자 코드, 이름 코드, 의미, retryable 여부, 후속 조치를 함께 문서화해야 한다.
- close code와 error code의 관계가 있으면 명시해야 한다.

### 14.4 에러 코드 테이블

에러 코드는 별도 코드 테이블을 source of truth로 사용해야 한다.

최소 컬럼:

- `statusCode`
- `nameCode`
- `retryable`
- `defaultMessage`
- `requiredAction`

예시:

| statusCode | nameCode | retryable | 의미 | requiredAction |
| --- | --- | --- | --- | --- |
| `401` | `AUTH_REJECTED` | `false` | 인증 실패 | 토큰 갱신 또는 재로그인 요구 |
| `408` | `REQUEST_TIMEOUT` | `true` | 응답 제한 시간 초과 | 재시도 정책 적용 또는 사용자에게 timeout 표시 |
| `410` | `SESSION_EXPIRED` | `true` | 세션 만료/유실 | 기존 세션 폐기 후 새 세션 생성 또는 fail-fast |
| `413` | `PACKET_TOO_LARGE` | `false` | 패킷 크기 초과 | payload 축소 또는 chunk 전송 사용 |
| `500` | `INTERNAL_RUNTIME_ERROR` | `false` | 내부 런타임 오류 | 로그 확인 후 구현 수정 |

## 15. 보안 고려사항

- 인증 토큰은 세션 ID와 분리한다.
- 연결 ID와 세션 ID도 서로 분리한다.
- 토큰 갱신 시 재연결 또는 별도 auth refresh 메시지를 지원할 수 있어야 한다.
- 민감 데이터는 로그에 남기지 않도록 redaction 훅을 제공한다.
- TLS 기반 `wss://`를 기본 전제로 한다.

## 16. 대표 유스케이스 매핑

### 16.1 실시간 채팅

- 채널 구독
- 메시지 publish
- reconnect 후 채널 자동 복원

### 16.2 대용량 데이터 전송

- chunked transfer
- 진행률 이벤트
- 실패 chunk 재시도

## 17. 현재 고정 범위

현재 문서 기준으로 구현 고정 대상으로 보는 항목:

- 연결과 세션의 분리
- 종료된 연결의 재사용 금지
- 기발급 토큰 기반 인증
- `StorageSupportable` 기반 NoSQL 저장 계약
- `4KB` 기본 패킷 제한과 auto chunk
- `nowMs()` 기반 공통 시간 소스
- 에러 코드 테이블 기반 `SocketError`
- 연결 timeout / handshake timeout / heartbeat timeout
- read 계열 요청의 제한적 자동 복구와 `messageId` 기반 중복 억제

추가 개선 backlog는 [docs/todo.md](./todo.md) 에서 관리한다.

### 16.3 온라인 협업

- 공용 채널 broadcast
- request-response 혼합
- presence/heartbeat 기반 상태 유지

## 17. MVP 범위 제안

1차 MVP에 포함:

- connect/disconnect
- session init/resume
- heartbeat
- reconnect
- send/request
- subscribe/publish
- pending queue
- 기본 JSON protocol

2차 확장:

- chunk transfer
- binary transport
- custom serializer
- advanced metrics hooks
- auth refresh flow

## 18. 구현 전 확인할 의사결정

구현 전에 아래 항목은 확정하는 것이 좋다.

1. 서버가 세션 상태를 저장할 외부 저장소 종류
2. ack를 기본값으로 둘지 선택 기능으로 둘지
3. chunk 전송의 최대 크기와 checksum 정책
4. 브라우저 저장소 기본 전략
5. Node 배포 형식을 ESM only로 갈지 dual package로 갈지
6. 서버-클라이언트 간 표준 메시지 타입 네이밍 규칙
7. 다중 연결에서 `primary` 승격 규칙
8. sessionId를 클라이언트 생성으로 둘지 서버 발급으로 둘지
9. auth 실패, session 만료, protocol 오류에 대한 close code 계약
10. out-of-order chunk와 duplicate chunk 처리 정책

## 19. 추천 다음 단계

1. 이 문서를 기준으로 서버-클라이언트 공통 프로토콜을 먼저 확정한다.
2. 이후 공개 API 타입 정의 파일을 설계한다.
3. 마지막으로 브라우저/Node transport adapter 구현 순서를 정한다.
