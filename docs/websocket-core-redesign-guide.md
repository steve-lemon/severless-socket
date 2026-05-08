# WebSocket Core Redesign Guide

이 문서는 지금까지의 설계, 구현, 실험, 문제 분석을 바탕으로 재개발 또는 최적화 시 핵심적으로 다시 지켜야 할 지원 범위를 정리한 기준 문서다.

목적:

- 구현 세부와 무관하게 유지해야 하는 웹소켓 코어 요구사항을 다시 고정한다.
- 실제로 드러난 문제점과 개선 포인트를 재개발 입력 자료로 남긴다.
- 성능, 내구성, 관측 가능성까지 포함한 검증 관점을 한 문서에서 연결한다.

## 1. 이 문서가 다루는 범위

대상:

- 브라우저/Node 공용 웹소켓 클라이언트 코어
- 서버리스 친화형 세션/연결 복구 계층
- 요청-응답, hook push, chunk upload, chat sync 같은 상위 동작의 기반 전송 계층

비대상:

- 특정 UI 프레임워크 구현 상세
- 특정 서버 벤더 전용 코드
- 도메인별 화면 정책

## 2. 재개발에서 절대 유지할 핵심 개념

- `연결`은 1회성 물리 웹소켓 연결이다.
- 종료된 연결은 재사용할 수 없고, 재연결은 항상 새 연결 생성이다.
- `세션`은 인증된 유저의 논리 상태이며, 여러 연결 생명주기를 가로질러 유지될 수 있다.
- 서버리스 환경에서는 서버 메모리를 신뢰하지 않고, 세션/전송 상태는 복구 가능하게 다뤄야 한다.
- 상위 API는 `getProfile()` / `setProfile()` 같은 비즈니스 함수처럼 보여야 하고, 연결 유지 로직은 하위 레이어가 흡수해야 한다.
- 채팅형 동기화는 서버가 authoritative head를 제공하고, 실제 sync 수행 책임은 클라이언트가 가진다.

## 3. 웹소켓 코어가 반드시 지원해야 할 기능

### 3.1 연결 수립과 handshake

- 고정 endpoint 연결
- 연결 timeout과 handshake timeout 분리
- 인증 포함 `session.init`
- 저장된 세션 기반 `session.resume`
- 연결 성공 직후 `connectionId` 확보
- handshake 완료 전 조기 종료 감지

핵심 이유:

- 서버리스 환경에서는 연결 성공과 세션 활성화가 같은 순간이 아니다.
- “소켓 open”과 “비즈니스 요청 가능 상태”를 구분하지 않으면 오류 처리가 흐려진다.

대표 케이스:

- 소켓 연결 성공 후 handshake 응답이 오지 않음
- 연결은 열렸지만 인증 실패
- 기존 `sessionId`는 있으나 서버에서 세션 만료

### 3.2 연결 종료와 재연결

- 끊어진 연결 자동 감지
- 새 연결 생성 후 세션 복구
- recovery window 안의 요청 재전송
- recovery window 초과 시 최종 실패
- 종료 원인별 분기
  - 수동 종료
  - 네트워크 단절
  - heartbeat timeout
  - handshake 중 조기 종료
  - session resume 거절

핵심 이유:

- 연결 단절은 정상 운영 중 자주 발생하는 기본 사건이다.
- 재연결이 “예외 처리”가 아니라 “정상 플로우”여야 한다.

대표 케이스:

- `getProfile()` 요청 직후 연결 종료
- 재연결 성공 후 동일 세션으로 요청 재전송
- 10초 내 복구 실패 시 최종 `SocketError`

### 3.3 heartbeat와 stale connection 감지

- idle disconnect 회피용 heartbeat
- pong timeout 감지
- timeout 시 stale connection 폐기
- 서버 시간 동기화 정보 반영
- heartbeat와 일반 request timeout 구분

핵심 이유:

- 서버리스 게이트웨이는 유휴 연결을 종료할 수 있다.
- 죽은 연결을 오래 붙잡고 있으면 모든 상위 요청이 느리게 실패한다.

대표 케이스:

- `pong 1회 누락` 후 timeout 발생
- 연결 종료, 새 `connectionId`, 세션 복구
- reconnect 이후 chat sync와 request path가 정상 복구

### 3.4 요청-응답형 RPC 계층

- 비즈니스 API를 비동기 함수 형태로 제공
- `requestId` 기반 상관관계 유지
- 요청 timeout
- retryable / non-retryable 요청 구분
- 중복 응답 무시
- 연결 종료 중 in-flight request 정리

핵심 이유:

- 상위 API는 단순해야 하지만, 실제 네트워크는 비결정적이다.
- 동일한 실패라도 읽기 요청과 쓰기 요청의 처리 방식이 다르다.

대표 케이스:

- `getProfile()`은 재시도 가능
- `setProfile()`은 idempotency 없으면 자동 재전송 금지
- 동일 `requestId` 응답이 2회 와도 첫 성공만 채택

### 3.5 서버 push / hook 수신

- request-response와 독립된 push 수신
- `onHook()` 형태의 리스너 제공
- 중복 hook 감지
- hook와 sync 간 책임 분리

핵심 이유:

- 서버는 비즈니스 이벤트를 먼저 알려주고, 클라이언트는 나중에 상세 sync를 수행할 수 있어야 한다.

대표 케이스:

- `chat.tail.updated` hook 수신 후 room sync enqueue
- hook 누락 시 heartbeat hint 또는 주기 sync로 복구

### 3.6 패킷 크기 제어와 자동 chunk 전송

- 기본 최대 패킷 크기 `4KB`
- 설정 가능한 `maxPacketBytes`
- 직렬화 후 실제 바이트 크기 기준 계산
- 대용량 payload 자동 chunk 분할
- chunk ack 처리
- finalize 단계에서 조립 완료
- 필요 시 응답도 chunk 대상 고려

핵심 이유:

- 텍스트 기반 JSON도 metadata 포함 시 쉽게 임계값을 넘는다.
- 상위 호출자가 수동 chunk 처리까지 알 필요는 없다.

대표 케이스:

- `thumbnail`이 packet limit 초과
- chunk 병렬 전송
- 서버 임시 저장
- finalize 요청으로 완전한 `Profile` 조립

### 3.7 시간 보정과 공통 clock

- 런타임 코드에서 직접 `Date.now()` 의존 금지
- `nowMs()` 같은 공통 시간 함수 사용
- 서버 `serverTime`으로 오프셋 보정
- timeout, metric, 사용자 표시 시간에 같은 기준 사용

핵심 이유:

- 브라우저/디바이스 시간이 틀어져 있으면 latency 계산과 timeout 판단이 흐려진다.

대표 케이스:

- 초기 연결 시 서버 시간 수신
- 메시지 `sentAtMs` / `receivedAtMs` / `deliveryGapMs` 계산
- 이력 sync에는 실제 수신 시간이 없으므로 지연 시간 미표시

### 3.8 에러 표준화

- 공통 `SocketError`
- 상태 코드 + 이름 코드 테이블
- 메시지 포맷 `4XX SOME_CODE - message @func()`
- 원인별 후속 액션 문서화

핵심 이유:

- 연결 에러, 세션 에러, auth 에러, packet 에러, throttle 에러가 한 덩어리로 보이면 운영이 어려워진다.

대표 케이스:

- `409 CONNECTION_CLOSED - Connection closed while requests were in flight. @handleSocketClosed()`
- `401 AUTH_*`
- `408 REQUEST_TIMEOUT_*`

### 3.9 동기화 엔진 기반 확장성

- serverSeq 기반 mirror state
- latest 우선 동기화
- hole / backlog 추적
- 동시에 수행할 sync 개수 설정
- scheduler 우선순위 정책
- active room / background room 차등 처리

핵심 이유:

- 채팅처럼 순서성이 중요한 도메인에서는 “push 받았으니 끝”이 아니라 “내 mirror가 authoritative state에 수렴하는가”가 중요하다.

대표 케이스:

- tail hook 1회 누락
- 최신 seq는 보이지만 중간 hole이 남음
- 후속 sync로 gap fill 수행

### 3.10 관측 가능성과 운영 진단

- 상세 로깅 on/off
- 핵심 event callback
- metric callback
- snapshot 기반 monitor callback
- UI 친화형 관측 지표 제공

핵심 이유:

- 실환경 디버깅은 재현보다 관측이 먼저다.
- 특히 reconnect, duplicate, throttle, sync backlog는 로그 없이는 원인 파악이 어렵다.

대표 지표:

- connection state
- sessionId / connectionId
- request retry count
- heartbeat timeout count
- duplicate ignored count
- queueDepth
- activeSyncs
- pendingOutboundMessages
- latency
- message loop time

## 4. 지금까지 드러난 주요 문제점과 교훈

### 4.1 연결과 세션을 섞으면 오류가 커진다

문제:

- “소켓이 열렸다”를 “세션 준비 완료”로 취급하면 handshake 실패와 auth 실패가 흐려진다.

교훈:

- 연결 레벨과 세션 레벨 상태 전이를 분리해야 한다.

### 4.2 재연결은 성공했는데 데이터는 완전히 복구되지 않을 수 있다

문제:

- 최신 메시지는 보이지만 중간 seq hole이 남아 목록이 비어 보이는 현상이 있었다.

교훈:

- reconnect 성공만으로 복구 완료로 판단하면 안 된다.
- `appliedLatestSeq < knownLatestSeq` 같은 mirror 불일치 감지가 필요하다.

### 4.3 실시간 수신과 초기 이력 sync를 같은 메타 규칙으로 다루면 잘못된 지연 시간이 나온다

문제:

- 페이지 reload 후 과거 메시지에 큰 `+Nms`가 붙는 문제가 있었다.

교훈:

- live delivery timing과 history hydration은 다른 경로로 다뤄야 한다.
- 실제 `receivedAtMs`가 없는 이력에는 delivery gap을 표시하면 안 된다.

### 4.4 샘플링 상태와 이벤트 상태를 섞으면 타임라인 표시가 사라질 수 있다

문제:

- 연결 종료/재연결 세로선이 샘플 포인트 label에 의존해 사라졌다.

교훈:

- 연속 metric과 discrete event는 다른 저장 구조로 분리해야 한다.

### 4.5 fault 주입은 누적 상태라는 점을 UI가 분명히 보여줘야 한다

문제:

- delay 입력값과 실제 적용 fault 상태가 다를 때 혼동이 생겼다.

교훈:

- “입력값”과 “현재 적용값”을 분리해 보여줘야 한다.
- fault는 connection scope라는 점을 명확히 해야 한다.

### 4.6 쓰기 요청은 읽기 요청과 같은 재시도 정책을 쓰면 위험하다

문제:

- 연결 종료 직전 write가 중복 적용될 가능성이 있다.

교훈:

- read / write / finalize를 분리한 재시도 정책이 필요하다.
- idempotency key나 commit token 없이 write 자동 재전송은 보수적으로 다뤄야 한다.

## 5. 성능 관점에서 꼭 챙겨야 할 항목

### 5.1 지연

- connect latency
- handshake latency
- request round-trip
- chunk ack latency
- finalize latency
- message visible latency
  - pending visible
  - confirmed visible
  - mirrored visible on other clients

### 5.2 처리량

- 초당 request 수
- 초당 hook 수
- 초당 sync fetch 수
- 초당 chunk upload 수

### 5.3 메모리와 큐 압력

- pending request 수
- dedupe cache 크기
- room sync queue 길이
- chunk upload in-flight 수

### 5.4 백프레셔/쓰로틀 대응

- retry 증가율
- timeout 증가율
- ack 지연 증가
- NoSQL write burst 대응
- chunk finalize 병목 여부

## 6. 내구성 관점에서 꼭 챙겨야 할 항목

- 장시간 연결 유지 중 heartbeat 안정성
- idle 5분 전후 reconnect 안정성
- 최대 연결 수명 근접 시 복구 안정성
- 동일 세션의 다중 연결 가능성
- partial failure 이후 최종 수렴성
- duplicate / reordered / delayed delivery 허용성
- mock과 real 간 행위 일치성

## 7. 재개발 시 권장 레이어 구조

### 7.1 transport / session core

책임:

- websocket lifecycle
- session init/resume
- heartbeat
- timeout
- reconnect
- request correlation
- dedupe
- fault hooks
- common monitoring

### 7.2 business rpc layer

책임:

- `getProfile()` / `setProfile()` 같은 상위 API
- hook payload decode
- chunk upload orchestration
- retryability hint 전달

### 7.3 sync engine layer

책임:

- room mirror state
- seq tracking
- sync scheduler
- gap fill / catch-up
- monitor snapshot

### 7.4 UI / app integration layer

책임:

- React hook / callback binding
- timeline / graph rendering
- fault panel / debug console
- 운영 관찰 도구

## 8. 재개발 시 추천하는 검증 케이스

### 8.1 연결/세션

- 정상 `session.init`
- 저장된 세션으로 `session.resume`
- 잘못된 토큰으로 인증 실패
- resume 거절 후 fallback 정책 검증
- 종료된 연결 재사용 금지 검증

### 8.2 신뢰성

- 요청 송신 직후 연결 종료
- reconnect 후 read 요청 재전송
- recovery window 초과 최종 실패
- 중복 응답 무시
- duplicate hook 무시

### 8.3 heartbeat

- pong 누락 1회
- idle 상태 장시간 유지
- heartbeat timeout 후 reconnect

### 8.4 chunk upload

- packet limit 이하 일반 payload
- packet limit 초과 thumbnail upload
- 일부 chunk ack 지연
- finalize만 재시도 가능한 구조 검증

### 8.5 mirror sync

- tail hook 정상 수신
- tail hook 1회 누락
- 최신 seq 우선 sync
- hole 발생 후 gap fill
- active room / background room 우선순위 차이

### 8.6 fault injection

- outbound delay
- drop next pong
- drop next tail hook
- close on next request
- reconnect 이후 fault scope 초기화

### 8.7 브라우저/Node 호환

- 브라우저 번들에서 node-only 의존성 미포함
- Node 런타임에서 websocket adapter 동작
- 공통 API surface 동일성

## 9. 재개발 우선순위 추천

1. transport / session core를 가장 먼저 고정
2. 에러 코드와 시간 규칙을 초기에 고정
3. read/write/finalize 재시도 정책을 초기에 분리
4. chunk flow control과 throttle 대응을 다음 단계에서 구체화
5. sync engine은 authoritative seq 모델 위에서 독립적으로 확장
6. mock/runtime/log schema를 real conformance 기준으로 유지

## 10. 이 문서와 함께 볼 문서

- 상위 요구사항: [high-level-requirements.md](./high-level-requirements.md)
- 기본 요구사항: [basic-requirements.md](./basic-requirements.md)
- 상세 모듈 스펙: [module-spec.md](./module-spec.md)
- mirror sync 설계: [mirror-sync-design.md](./mirror-sync-design.md)
- fault 주입 도구: [network-fault-injection.md](./network-fault-injection.md)
- 검증 시나리오: [test-scenarios.md](./test-scenarios.md)
- 남은 개선 사항: [todo.md](./todo.md)
