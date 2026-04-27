# TODO

이 문서는 현재 스펙을 유지한 채, 이후 개선하거나 확장할 항목을 모아두는 backlog 문서다.

원칙:

- 이미 [docs/module-spec.md](/Users/dujung/Documents/ServerlessSocket/docs/module-spec.md) 에서 고정한 계약은 여기서 다시 흔들지 않는다.
- TODO는 “기능 확장”, “정책 구체화”, “실서버 적용”, “추가 검증” 관점으로만 적는다.
- 각 항목은 구현 전 `spec.ts` 또는 conformance 시나리오로 먼저 구체화하는 것을 권장한다.

## 연결 레이어

- reconnect backoff + jitter 정책을 옵션으로 분리
- close code별 reconnect 허용/금지 정책 테이블화
- `primary` / `standby` 다중 연결 상태 머신 구체화
- heartbeat interval을 서버 힌트 기반으로 동적 조정
- 브라우저 `visibilitychange` / 백그라운드 throttling 대응 정책 추가
- recovery 중 pending read request와 write request의 분리 정책 세분화

## 요청 복구

- `retryable request` 정책을 `getProfile()` 외 다른 read API에도 일반화
- write 계열 요청의 idempotency key 정책 정의
- mirror sync용 `clientMessageId(UUID)` 기반 idempotency / optimistic reconcile 규칙 구체화
- recovery window 동안 재전송 횟수 제한 옵션 추가
- request timeout과 recovery timeout의 telemetry 노출
- retry 시 request trace correlation 규칙 문서화

## 메시징 / 패킷

- 바이너리 payload 확장 계약 정의
- chunk transfer timeout / garbage collection 정책 추가
- out-of-order / duplicate chunk 재조립 spec를 실제 구현 spec로 확장
- packet overhead 계산을 helper API로 외부 노출할지 검토
- mirror sync용 range fetch / tail notify 프로토콜 초안 구체화
- heartbeat에 sync hint를 싣는 규칙과 payload size budget 정의

## 세션 / 인증

- token refresh provider 주입 구조 추가
- session resume 실패 시 `fail-fast` / `new-session` fallback 정책 옵션화
- 유저 다중 클라이언트와 다중 세션의 권한 모델 정리
- 세션 저장소 TTL 정리 정책을 실제 NoSQL adapter 수준에서 확정

## 저장소 / 서버 이식

- `StorageSupportable<SessionRecord>`용 DynamoDB adapter 초안 추가
- profile 저장소도 mock/real 공통 adapter 패턴으로 정리
- mock server core를 실제 서버 transport adapter에 붙이는 예제 추가
- structured log redaction 정책 추가

## 관측 / 운영

- `SessionMonitorEvent` / `SessionMetric`의 공개 계약을 안정화하고 버전 관리 규칙 추가
- monitoring callback의 이벤트 순서 보장 범위와 예외 케이스 문서화
- 최종 실패 시 `request.failed` 이벤트를 일관되게 발생시키도록 정리
- monitoring callback용 redaction 정책 추가:
  auth token, thumbnail data, 임시 파일 경로, 내부 request payload
- 연결 상태 변화 이벤트를 공개 API로 노출
- metrics hook 추가:
  connect latency, handshake latency, retry count, timeout count
- logger / OpenTelemetry / metrics backend로 바로 연결할 수 있는 adapter helper 추가
- structured log와 client log schema 통합
- debug/info/warn/error 레벨별 logger contract 정리

## 성능 / 자원 관리

- chunk upload의 병렬 전송을 기본 정책으로 올릴지 재검토:
  서버 측 per-transfer 동시성 제어와 함께 spec로 먼저 고정
- 장시간 세션에서 dedupe cache의 메모리 사용량 상한과 eviction 정책 구체화
- 큰 `response.chunk` 재조립 시 메모리 사용량을 줄이는 streaming 또는 incremental assemble 전략 검토
- `receivedFiles` 같은 부가 메타데이터가 커질 때 packet size budgeting 규칙 보강
- transfer 임시 파일의 lifecycle 정리:
  finalize 성공, finalize 실패, timeout, 중단된 업로드 각각의 cleanup 정책 필요
- mirror sync에서 room별 hole 수가 커질 때 sync task coalescing 정책 정의
- active room / background room에 대한 freshness budget 정책 정의
- mirror sync scheduler의 round-robin, aging, quota 규칙 구체화

## 검증 / 시나리오

- `AUTH-003` 실제 spec 구현
- `CONN-003` primary/standby 승격 spec 구현
- `PACK-004` 역순/중복 chunk 재조립 spec 구현
- monitoring callback의 순서/중복/최종 실패 이벤트 spec 추가
- 대용량 finalize 업로드의 temp file cleanup spec 추가
- 큰 응답 chunk 재조립의 memory pressure spec 또는 stress test 추가
- `RELY-002` reconnect 중 pending queue 유지 spec 구현
- `RELY-003` close code 기반 reconnect 분기 spec 구현
- mirror sync의 gap fill / tail catch-up / duplicate notify 무시 시나리오 추가
- throttle 상황에서 sync priority downgrade / adaptive backoff 시나리오 추가
- heartbeat head hint 기반 resync 판단 시나리오 추가
- optimistic message와 confirmed message의 `clientMessageId` reconcile 시나리오 추가
- real server conformance suite를 CI opt-in 단계로 정리
