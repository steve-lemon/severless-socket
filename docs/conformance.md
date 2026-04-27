# Conformance And Log Comparison

이 문서는 mock 서버와 실제 서버가 같은 계약을 따르는지 검증하는 방법을 설명한다.

## 원칙

- mock 서버와 실제 서버는 같은 시나리오 spec를 통과해야 한다.
- 값 자체보다 계약을 비교한다.
- 비교는 이벤트, 상태 전이, 로그를 함께 본다.

## 비교 대상

- 핸드셰이크 결과
- `session.created` / `session.resumed` 동작
- `connectionId` 재발급 여부
- 종료된 연결 재사용 금지
- `packet.too_large` 처리
- auto chunk 분할 결과
- close code 기반 후속 동작

## 구조화 로그

mock 서버는 `serverless-socket-log/v1` 스키마로 로그를 출력한다.

로그 필드 예시:

- `source`
- `phase`
- `event`
- `connectionId`
- `sessionId`
- `requestId`
- `messageId`
- `traceId`
- `details`

이 포맷은 실제 서버에서도 그대로 맞추는 것을 권장한다.

## 정규화 비교

환경마다 달라지는 값은 비교 전에 정규화한다.

- `connectionId` -> `<connection>`
- `sessionId` -> `<session>`
- `messageId` -> `<message>`
- timestamp는 비교 대상에서 제외

정규화 유틸은 [src/core/logger.ts](/Users/dujung/Documents/ServerlessSocket/src/core/logger.ts)에 있다.

## conformance 유틸

공용 trace 수집과 비교 유틸:

- [src/core/conformance.ts](/Users/dujung/Documents/ServerlessSocket/src/core/conformance.ts)

현재 제공 기능:

- mock target handshake trace 수집
- trace 간 이벤트 비교
- 구조화 로그 정규화 비교
- 실제 서버 endpoint가 있으면 opt-in 비교

## 실행

전체 spec:

```bash
npm run check
npm run build
npm run spec
```

실제 서버 비교를 켜고 싶다면:

```bash
REAL_SERVER_URL=wss://example.com/ws npm run spec
```

이 경우 `real target conformance` spec가 활성화된다.

## 실제 서버 이식 가이드

실제 서버 구현은 아래 순서를 권장한다.

1. transport adapter를 만든다.
2. 공통 envelope/packet/log 포맷을 그대로 사용한다.
3. 코어 런타임 규칙을 유지한다.
4. mock과 real에 같은 conformance spec를 적용한다.

핵심은 "코드를 복사"하는 것이 아니라, 코어 계약과 로그 포맷을 공유하는 것이다.
