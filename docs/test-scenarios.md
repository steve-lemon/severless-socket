# Test Scenarios

이 문서는 실제 구현 시 시나리오 기반 테스트 케이스의 기준 문서다.

목표:

- 구현 전에 검증 기준을 고정한다.
- 단위 테스트와 통합 테스트의 경계를 명확히 한다.
- 각 시나리오가 실제로 어떻게 자동화 가능한지 정의한다.

## 작성 원칙

- 모든 시나리오는 고유 ID를 가진다.
- 모든 시나리오는 준비 상태, 수행 절차, 기대 결과, 관측 포인트를 가진다.
- 모든 시나리오는 `spec.ts`로 자동화 가능한 방향을 명시한다.
- `now`는 현재 mock 서버 기준으로 바로 자동화 가능한 항목이다.
- `future`는 클라이언트 SDK 구현 또는 auth-aware mock 확장 이후 자동화할 항목이다.

## 자동화 레벨

- `now`: 현재 저장소 기준으로 바로 `spec.ts` 자동화 가능
- `mock-ready`: mock 서버 확장만 있으면 즉시 자동화 가능
- `future`: 클라이언트 SDK 본체 구현 이후 자동화

## 핵심 시나리오

### AUTH-001

- 제목: 기발급 토큰으로 세션 생성
- 목표: 기발급 토큰으로 인증 후 세션을 생성한다.
- 준비 상태:
  유효한 auth token fixture, 실행 중인 mock 서버
- 절차:
  연결 후 `session.init`에 토큰 포함
- 기대 결과:
  `session.created`, `sessionId` 저장, `connectionId`와 `sessionId` 분리
- 자동화:
  auth-aware mock 서버 기반 통합 spec

### AUTH-002

- 제목: 유효하지 않은 토큰으로 세션 생성 거절
- 목표: 인증 실패와 세션 만료를 구분한다.
- 준비 상태:
  인증 거절 fixture
- 절차:
  잘못된 토큰으로 `session.init`
- 기대 결과:
  세션 미생성, 인증 실패 에러 노출
- 자동화:
  에러 분기 통합 spec

### AUTH-003

- 제목: 세션 복구 시 토큰 재검증
- 목표: 재연결 시에도 세션이 현재 유저 토큰에 귀속됨을 검증한다.
- 자동화:
  유저 귀속 세션 fixture 기반 통합 spec

### SESS-001

- 제목: 연결 재수립 후 세션 복구
- 목표: 물리 연결이 바뀌어도 세션을 유지한다.
- 준비 상태:
  활성 세션, 저장된 `sessionId`
- 절차:
  연결 단절 후 자동 재연결 및 `session.resume`
- 기대 결과:
  새 `connectionId`, 동일 `sessionId`, `session.resumed`, 종료된 기존 연결 재사용 없음
- 자동화:
  강제 close 기반 재연결 spec

### SESS-002

- 제목: 세션 복구 실패 후 fallback 정책 확인
- 목표: 세션 만료 시 정책별 전환을 검증한다.
- 준비 상태:
  만료 session fixture
- 절차:
  `session.resume` 실패 후 fallback 수행
- 기대 결과:
  `new-session` 또는 `fail-fast` 정책대로 동작
- 자동화:
  파라미터 기반 상태 전이 spec

### CONN-001

- 제목: 기본 연결과 heartbeat 유지
- 목표: 연결 후 heartbeat가 정상 동작한다.
- 준비 상태:
  heartbeat 활성화
- 절차:
  연결 후 ping/pong 대기
- 기대 결과:
  `pong` 수신, timeout 없음
- 자동화:
  현재 mock 서버로 즉시 가능

### CONN-002

- 제목: proactive reconnect
- 목표: max lifetime 이전에 선제 재연결한다.
- 준비 상태:
  짧은 lifetime mock 설정
- 절차:
  연결 후 lifetime 임계 시점 관찰
- 기대 결과:
  강제 종료 전에 새 연결 준비
- 자동화:
  lifetime 축소 통합 spec

### CONN-003

- 제목: primary 장애 시 standby 승격
- 목표: 메인/백업 다중 연결에서 split-brain 없이 승격한다.
- 자동화:
  멀티 연결 상태 머신 통합 spec

### MSG-001

- 제목: request-response 기본 성공
- 목표: `requestId` 상관관계와 응답 payload를 검증한다.
- 자동화:
  request-response 통합 spec

### MSG-002

- 제목: 채널 publish fan-out
- 목표: 여러 클라이언트 간 broadcast를 검증한다.
- 자동화:
  멀티 소켓 통합 spec

### PACK-001

- 제목: 4KB 이하 텍스트 단일 패킷 처리
- 목표: 작은 텍스트는 chunk 없이 전송한다.
- 자동화:
  packetizer 단위 spec

### PACK-002

- 제목: 4KB 초과 텍스트 자동 chunk
- 목표: 큰 텍스트는 자동으로 chunk 분할한다.
- 자동화:
  현재 mock 서버로 즉시 가능

### PACK-003

- 제목: 제한 초과 단일 입력 패킷 거절
- 목표: 분할되지 않은 oversized packet을 서버가 거절한다.
- 자동화:
  현재 mock 서버로 즉시 가능

### PACK-004

- 제목: 역순 및 중복 chunk 재조립
- 목표: out-of-order와 duplicate chunk를 안전하게 처리한다.
- 자동화:
  assembler 단위 spec + socket 통합 spec

### PACK-005

- 제목: 대용량 thumbnail chunk upload + finalize
- 목표: `Profile.thumbnail.data`가 패킷 한도를 넘을 때 chunk upload와 finalize로 완전한 Profile을 저장한다.
- 준비 상태:
  활성 세션, 작은 packet limit, thumbnail fixture
- 절차:
  `setProfile()` 호출, chunk upload ack 수신, finalize request 전송
- 기대 결과:
  서버가 chunk를 조립한 후 완전한 Profile과 수신 파일 메타데이터를 응답하고, 큰 응답은 필요 시 auto chunk 처리됨
- 자동화:
  loopback runtime 기반 client/profile integration spec

### RELY-001

- 제목: ack-required 메시지 ack 수신
- 목표: ack 타이밍과 상관관계를 검증한다.
- 자동화:
  ack 순서 통합 spec

### RELY-002

- 제목: 재연결 중 pending queue 유지
- 목표: 연결 손실 중 보류 메시지를 안전하게 재전송한다.
- 자동화:
  강제 단절 + 재시도 통합 spec

### RELY-003

- 제목: close code 기반 재연결 분기
- 목표: 종료 원인에 따라 retry 여부를 결정한다.
- 자동화:
  close code 파라미터 통합 spec

### RELY-004

- 제목: retryable read request 자동 복구
- 목표: `getProfile()` 같은 읽기 요청이 timeout 또는 연결 손실 후 새 연결에서 재전송되는지 검증한다.
- 준비 상태:
  활성 세션, retryable request 정책 활성화
- 절차:
  읽기 요청 전송 후 timeout 또는 연결 종료 유도, 새 연결에서 `session.resume`, 요청 재전송
- 기대 결과:
  recovery window 안에서는 정상 응답 반환, recovery window 초과 시 최종 error, 중복 응답은 무시
- 자동화:
  fake socket 기반 세션 레이어 spec

## 소스 오브 트루스

- 시나리오 카탈로그: [src/test-scenarios.ts](/Users/dujung/Documents/ServerlessSocket/src/test-scenarios.ts)
- 카탈로그 검증 spec: [src/test-scenarios.spec.ts](/Users/dujung/Documents/ServerlessSocket/src/test-scenarios.spec.ts)
- 현재 실행 가능한 통합 spec: [src/mock-server.spec.ts](/Users/dujung/Documents/ServerlessSocket/src/mock-server.spec.ts)

## 바로 실행 가능한 검증

현재 저장소에서 바로 검증 가능한 항목:

- `CONN-001`
- `PACK-002`
- `PACK-003`
- `RELY-004`
- `PACK-005`

실행 명령:

```bash
npm run check
npm run build
npm run spec
```
