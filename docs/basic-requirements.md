# Basic Requirements

이 문서는 이번 세션에서 반복적으로 확인된 “기본 요구사항”을 별도로 정리한 문서다.

목적:

- 구현 방식이 바뀌어도 계속 유지해야 하는 공통 기준을 모은다.
- 세부 스펙 문서와 TODO 문서 사이에서 흔들리기 쉬운 기본 규칙을 고정한다.
- 이후 작업 시 “기본적으로 무엇을 지켜야 하는가”를 빠르게 확인할 수 있게 한다.

적용 범위:

- 클라이언트 연결 레이어
- 비즈니스 API 레이어
- mock 서버 / 실제 서버 적합성 검증
- 문서화 / 테스트 / 모니터링 규칙

## 1. 아키텍처 기본 원칙

- 서버리스 제약을 우회하지 않고 전제로 설계한다.
- 연결과 세션을 분리한다.
- 연결 유지 책임과 비즈니스 호출 책임을 분리한다.
- 브라우저와 Node에서 같은 상위 API 경험을 제공한다.
- mock과 real은 같은 계약과 같은 시나리오 기반 검증으로 비교 가능해야 한다.
- `client-v1`은 안정적인 연결/세션/비즈니스 호출 기준선으로 유지한다.
- `client-v2`는 채팅형 동기화 엔진과 UI 친화적 monitor snapshot 실험축으로 분리해 다룬다.

## 2. 연결과 세션

- `연결`은 웹소켓 물리 연결이며 연결마다 새 `connectionId`가 생긴다.
- 연결은 1회성 자원이며 끊긴 뒤 재사용할 수 없다.
- 재연결은 “기존 연결 재사용”이 아니라 “새 연결 생성 + 세션 복구”로 처리한다.
- `세션`은 인증 이후 유저와 서버 사이의 논리 상태다.
- 하나의 세션은 시간 흐름에 따라 여러 연결을 가질 수 있다.
- 하나의 세션은 메인/백업 같은 다중 연결 확장 가능성을 고려해야 한다.

## 3. 인증과 유저

- 인증은 새 토큰 발급이 아니라 기발급 토큰 검증을 의미한다.
- 세션 생성과 세션 복구 모두 인증 검증 대상이 될 수 있다.
- 인증 실패와 세션 만료는 다른 상태로 다뤄야 한다.
- 세션은 반드시 인증된 유저에 귀속되어야 한다.

## 4. 전송과 패킷

- 기본 전송 형식은 JSON envelope다.
- 각 메시지는 `messageId`를 가질 수 있어야 한다.
- 요청-응답 메시지는 `requestId`로 상관관계를 유지해야 한다.
- 기본 최대 패킷 크기는 `4KB`이며 설정으로 조절 가능해야 한다.
- 패킷 크기는 문자 수가 아니라 직렬화 후 실제 바이트 길이 기준으로 계산한다.
- 큰 텍스트/데이터는 자동으로 chunk로 나눠 전송할 수 있어야 한다.

## 5. 대용량 데이터 처리

- 패킷 한도를 넘는 데이터는 클라이언트가 자동 chunk 처리한다.
- chunk 전송 중에는 간단한 `ack` 기반 확인을 지원해야 한다.
- 서버는 chunk를 임시 저장한 뒤 finalize 단계에서 조립할 수 있어야 한다.
- finalize 이후 서버 응답도 필요하면 다시 chunk로 분할될 수 있어야 한다.

## 6. 신뢰성과 복구

- 연결 timeout과 handshake timeout은 분리해서 다뤄야 한다.
- heartbeat와 pong timeout으로 stale connection을 감지해야 한다.
- read 계열 요청은 retryable 정책을 적용할 수 있어야 한다.
- recovery window 안에서는 연결 복구 후 요청 재전송을 시도할 수 있어야 한다.
- recovery window를 넘기면 최종 에러로 종료해야 한다.
- 중복 메시지는 `messageId` 기준으로 무시할 수 있어야 한다.

## 7. 채팅 동기화 엔진

- 서버는 authoritative source로서 room별 순번(`serverSeq`)을 관리한다.
- 서버는 기본적으로 최신 head/tail 정보만 알려주고, 실제 동기화 수행 여부는 클라이언트 책임이다.
- 클라이언트는 room별 mirror state를 유지해야 한다.
- `client-v2`는 room snapshot과 monitor snapshot을 동시에 제공할 수 있어야 한다.
- 최신 항목은 오래된 backlog보다 우선적으로 동기화되어야 한다.
- 동시에 수행할 sync 개수는 설정 가능해야 한다.
- active room과 background room은 다른 freshness budget을 가질 수 있어야 한다.
- scheduler는 round-robin, aging, quota 같은 공정성 정책을 고려해야 한다.

## 8. 시간 규칙

- 런타임 코드에서 직접 `Date.now()`를 쓰지 않는다.
- 공통 시간 함수(`nowMs()`)를 기준으로 모든 timeout, metric, timestamp를 계산한다.
- 서버가 전달한 `serverTime`으로 로컬 오프셋을 보정할 수 있어야 한다.
- 클라이언트 시간이 틀어져도 상대적으로 안정적인 시간 계산이 가능해야 한다.

## 9. 에러 규칙

- 표준 에러 메시지 형식은 `4XX SOME_CODE - message @func()`를 따른다.
- `SocketError`를 공통 래퍼로 사용한다.
- 상태 코드와 에러 코드 테이블은 일관되게 관리한다.
- 내부 에러는 가능한 한 `SocketError`로 감싸서 외부에 노출한다.
- 에러는 후속 동작 기준까지 함께 문서화하는 것이 좋다.

## 10. 로깅과 모니터링

- 상세 로깅은 설정으로 on/off 가능해야 한다.
- `debug/info/warn/error` 수준을 구분할 수 있어야 한다.
- 상세 로깅이 꺼져 있어도 핵심 원인 추적용 `info/warn/error`는 남길 수 있어야 한다.
- 연결, handshake, request, retry, heartbeat timeout, duplicate 무시, chunk 처리, sync scheduler 주요 포인트에 로그를 남긴다.
- callback 기반 metric/event 수집이 가능해야 한다.
- React 같은 UI에서 바로 붙일 수 있도록 snapshot 기반 monitor callback을 지원하는 것이 좋다.
- monitor callback은 최초 subscribe 시점에 현재 snapshot을 즉시 줄 수 있는 구조가 좋다.

## 11. 성능 관찰

- 채팅 전송 후 내 화면에 pending 상태로 보일 때까지의 시간을 측정할 수 있어야 한다.
- 채팅 전송 후 confirmed 상태로 보일 때까지의 시간을 측정할 수 있어야 한다.
- sync 엔진은 queue depth, active syncs, rooms needing sync, pending outbound 같은 집계 상태를 노출하는 것이 좋다.

## 12. 저장소 계약

- 서버 저장은 NoSQL 스타일 문서 저장을 전제로 한다.
- 공통 저장 계약은 `Model`, `StorageSupportable<T>`로 유지한다.
- mock과 real은 같은 저장 계약 위에서 동작해야 한다.
- 런타임 친화적 구조와 저장 친화적 구조는 분리할 수 있어야 한다.

## 13. 테스트와 검증

- 새 코드나 새 기능에는 항상 대응하는 `*.spec.ts`를 함께 둔다.
- spec는 단순 문법 검증이 아니라 실제 동작 검증이 되어야 한다.
- 문서 시나리오와 자동 spec가 서로 어긋나지 않도록 유지한다.
- mock과 real은 가능하면 같은 conformance spec로 비교해야 한다.
- 브라우저 호환이 중요한 기능은 실제 브라우저에서도 확인 가능해야 한다.

## 14. 문서화 원칙

- 반복적으로 참조되는 공통 규칙은 별도 문서로 정리한다.
- 상위 계약은 `docs/module-spec.md`에 둔다.
- 사용법/진입점은 `README.md`에 둔다.
- 실험적이거나 확정 전인 확장은 `docs/todo.md`에 둔다.
- 특정 주제는 별도 문서로 분리한다.
- 문서에는 절대 경로 대신 저장소 기준 상대 경로를 사용한다.
- npm 공개 경계는 `package.json`의 `exports`와 [npm-module-design.md](./npm-module-design.md)를 기준으로 유지한다.
- 사용자는 내부 `dist` 파일 경로가 아니라 공개 entry point를 import해야 한다.

## 15. 현재 참조 문서

- 상위 스펙: [module-spec.md](./module-spec.md)
- 상위 요구사항: [high-level-requirements.md](./high-level-requirements.md)
- npm 모듈 설계: [npm-module-design.md](./npm-module-design.md)
- React 연동: [react-chat-sync.md](./react-chat-sync.md)
- 테스트 시나리오: [test-scenarios.md](./test-scenarios.md)
- 개선 backlog: [todo.md](./todo.md)
