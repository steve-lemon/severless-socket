# Mirror Sync Design

이 문서는 채팅과 같이 시간순 정렬이 명확한 데이터에 대해, 서버와 클라이언트가 각각 "미러"를 유지하는 방식의 동기화 설계안을 정리한다.

핵심 전제:

- 서버는 authoritative source다.
- 각 채팅 항목은 서버에서 확정된 순번을 가진다.
- 클라이언트는 서버의 전체 상태를 항상 실시간으로 밀어받지 않는다.
- 서버는 기본적으로 "현재 마지막 번호"만 알리고, 실제 동기화 수행 여부와 범위 결정은 클라이언트가 맡는다.

이 문서는 현재 연결/세션 스펙 위에서 동작할 수 있는 상위 설계안이다.

## 1. 목표

- 채팅 데이터를 모든 클라이언트에서 같은 시간순으로 재구성할 수 있어야 한다.
- 네트워크 지연, reconnect, duplicate delivery, throttle 상황에서도 최종 일관성을 유지해야 한다.
- 서버 push 트래픽을 줄이고, 클라이언트가 필요한 만큼만 가져가도록 설계해야 한다.
- 동기화 우선순위를 도입해 중요한 데이터부터 먼저 맞출 수 있어야 한다.

## 2. 핵심 개념

### 2.1 서버 순번

서버는 채팅 메시지를 수용할 때 각 room 또는 stream 단위로 단조 증가하는 `serverSeq`를 부여한다.

예시:

- room `A`의 첫 메시지: `serverSeq = 1`
- 다음 메시지: `serverSeq = 2`
- 그 다음 메시지: `serverSeq = 3`

이 순번은 최종 정렬 기준이다.

추가로 각 클라이언트가 reconnect 이후 기준점을 다시 잡을 수 있도록, 서버는 room 또는 stream별 현재 head 정보를 재노출할 수 있어야 한다.

### 2.2 클라이언트 미러

클라이언트는 각 room 또는 stream에 대해 아래 상태를 가진 로컬 미러를 유지한다.

- `knownLatestSeq`
  서버가 최근에 알려준 마지막 순번
- `appliedLatestSeq`
  클라이언트가 실제로 로컬에 반영 완료한 마지막 연속 순번
- `holes`
  중간에 비어 있는 순번 범위
- `localItems`
  이미 수신 또는 동기화 완료한 항목
- `streamHead`
  최근 heartbeat 또는 sync 응답으로 확인한 서버 기준 head 정보

즉, 클라이언트는 "서버가 어디까지 갔는지"와 "내가 어디까지 따라왔는지"를 분리해서 관리한다.

`streamHead`는 다음과 같은 용도로 사용한다.

- reconnect 직후 최신 기준점 복구
- 오랫동안 notify가 없었던 room의 최신성 재확인
- `knownLatestSeq`가 오래되었는지 판단

### 2.3 동기화 엔진

동기화 엔진은 각 stream의 미러 상태를 보고, 어떤 데이터를 어떤 순서로 가져올지 결정하는 레이어다.

역할:

- gap 감지
- 우선순위 계산
- fetch 범위 계산
- throttle 상황에서의 전송량 조절
- 중복 수신 무시
- 최종 정렬 반영

## 3. 기본 동작 모델

### 3.1 신규 메시지 생성

1. 어떤 클라이언트가 채팅을 서버에 전송한다.
2. 서버는 저장 성공 후 `serverSeq`를 부여한다.
3. 서버는 해당 room의 `latestSeq`가 갱신되었다는 사실만 구독 중 클라이언트에 알린다.
4. 각 클라이언트는 `latestSeq > appliedLatestSeq` 또는 `latestSeq`가 예상보다 많이 앞선 경우 sync 필요 상태로 표시한다.
5. 실제 데이터 fetch는 각 클라이언트가 자체 판단으로 수행한다.

### 3.1.1 heartbeat 기반 head 재동기화

기본 notify 외에도 heartbeat 또는 session control 응답에 head 정보를 실을 수 있다.

추천 예시:

- 현재 구독 중 room들의 `latestSeq` 요약
- 클라이언트가 마지막으로 확인한 `latestSeq`와의 차이 힌트
- 선택적으로 `streamEpoch` 또는 `streamVersion`

이 방식의 장점:

- notify를 놓친 클라이언트도 reconnect 후 빠르게 기준점을 회복할 수 있다.
- 별도 full sync 요청 전에 "sync가 필요한지"를 값싸게 판단할 수 있다.

### 3.2 서버 push 최소화

서버는 기본적으로 아래 정도만 push한다.

- `roomId`
- `latestSeq`
- 선택적으로 `hintPriority`, `changedAt`, `estimatedGap`

서버는 전체 메시지 본문을 매번 fan-out 하지 않아도 된다.

이 방식의 장점:

- 서버 push 트래픽을 줄일 수 있다.
- 느린 클라이언트가 전체 fan-out을 막지 않는다.
- 클라이언트마다 다른 동기화 전략을 적용할 수 있다.

### 3.3 클라이언트 동기화

클라이언트는 아래 둘 중 하나 또는 혼합 방식으로 데이터를 맞춘다.

- `range fetch`
  `fromSeq..toSeq` 범위를 서버에 요청
- `item fetch`
  특정 `serverSeq` 또는 특정 message id만 요청

채팅은 대부분 range fetch가 더 자연스럽다.

## 4. 정렬과 표시 규칙

### 4.1 최종 정렬 기준

채팅 표시의 최종 기준은 `serverSeq`다.

이유:

- 클라이언트 로컬 시간은 틀릴 수 있다.
- 서버 수신 시각은 동일 기준으로 관리 가능하다.
- reconnect 이후에도 같은 순서로 다시 구성 가능하다.

### 4.2 로컬 임시 표시

사용자 입력 직후에는 optimistic item을 임시 표시할 수 있다.

추천 방식:

- 임시 항목은 `localPendingId`를 가진다.
- 모든 클라이언트 발신 메시지는 별도의 `clientMessageId`를 UUID로 가진다.
- 서버 확정 응답이 오면 해당 항목을 `serverSeq` 기반 확정 항목으로 치환한다.
- 최종 정렬은 항상 확정된 `serverSeq`를 따른다.

`clientMessageId`의 역할:

- 재전송 시 같은 사용자 의도를 식별
- 서버 저장 시 idempotency 판단 보조
- optimistic item과 authoritative item 매칭
- 추후 문제 분석 시 end-to-end trace key 역할

### 4.3 홀(hole) 처리

예를 들어 클라이언트가 `seq=101`은 받았는데 `seq=100`을 못 받았을 수 있다.

이 경우:

- `101`은 미리 캐시에 둘 수 있다.
- UI에는 정책에 따라 바로 보여주거나, hole 표시와 함께 보여줄 수 있다.
- `appliedLatestSeq`는 연속 구간까지만 증가시킨다.

즉:

- `98`, `99`, `101`을 가진 경우
- `appliedLatestSeq = 99`
- `holes = [100]`

### 4.4 항목 단위 상태 관리

각 채팅 항목은 단순 데이터뿐 아니라 상태를 함께 가진다.

추천 상태 예시:

- `pending`
  로컬에서 생성됐지만 서버 확정 전
- `acked`
  서버가 수신은 확인했지만 최종 `serverSeq` 확정 전
- `confirmed`
  `serverSeq`가 부여되어 authoritative item이 된 상태
- `missing`
  해당 순번의 hole이 감지된 상태
- `deleted`
  삭제 또는 숨김 처리된 상태
- `failed`
  최종 실패로 사용자 재시도 또는 폐기가 필요한 상태

이 상태 모델을 두면 삭제/수정/실패/재전송 같은 흐름을 항목 단위로 다루기 쉬워진다.

## 5. 동기화 엔진 설계

### 5.1 우선순위 모델

동기화 엔진은 각 sync task에 우선순위를 매긴다.

추천 우선순위 예시:

- `P0`
  현재 보고 있는 room의 최신 hole 메우기
- `P1`
  현재 보고 있는 room의 최신 tail 동기화
- `P2`
  백그라운드 room의 최신 tail 동기화
- `P3`
  오래된 history preload
- `P4`
  재정렬 검증, checksum 검증, 보조 메타데이터 동기화

핵심은 "채팅 항목 자체의 중요도"보다 "사용자가 지금 필요한 정합성"을 우선시하는 것이다.

### 5.2 sync task 단위

동기화 엔진은 아래 같은 task를 큐에 넣는다.

- `fill-gap(roomId, fromSeq, toSeq, priority)`
- `catch-up-tail(roomId, fromSeq, toSeq, priority)`
- `backfill-history(roomId, beforeSeq, limit, priority)`
- `revalidate-range(roomId, fromSeq, toSeq, priority)`

### 5.3 추천 스케줄링 규칙

- 더 높은 priority task를 먼저 수행
- 같은 priority에서는 더 작은 hole을 먼저 메움
- 현재 화면에 보이는 room을 우선
- throttle 상황에서는 bulk task를 뒤로 미룸

### 5.4 스케줄러 공정성

동기화 엔진은 단순 priority queue만이 아니라 scheduler 관점의 공정성 규칙을 가져야 한다.

추천 방식:

- 우선순위 그룹 내부에서는 round-robin으로 room별 task를 순환
- 오래 대기한 task는 aging으로 priority를 점진 상향
- active room에 더 많은 quota를 주되, background room도 최소 실행 기회를 보장
- 큰 range fetch 하나가 긴 시간 독점하지 않도록 task를 작은 chunk로 분할

이 방식의 장점:

- busy room이 모든 자원을 독점하는 현상을 줄일 수 있다.
- background room의 mirror도 영구히 뒤처지지 않는다.
- throttle 상황에서도 전체 시스템의 신선도를 완만하게 유지할 수 있다.

## 6. 서버 책임과 클라이언트 책임

### 6.1 서버 책임

- 메시지를 authoritative하게 저장
- stream 단위 단조 증가 `serverSeq` 부여
- `clientMessageId` 기준 중복 전송을 식별할 수 있는 여지 제공
- `latestSeq` 알림 제공
- heartbeat 또는 resume 응답에서 head 정보 재노출 가능
- 범위 fetch API 제공
- 중복 요청에도 같은 결과를 줄 수 있도록 안정적 응답 제공

### 6.2 클라이언트 책임

- `latestSeq`와 `appliedLatestSeq` 차이 감지
- heartbeat 기반 head 정보와 local mirror를 대조해 sync 필요 여부 재판단
- sync 필요 여부 판단
- 어떤 범위를 어떤 우선순위로 가져올지 결정
- 중복 제거
- hole 추적
- 항목 단위 상태 전이 관리
- UI 반영 시점 결정

이 구조에서는 "동기화 수행 여부는 각 클라이언트의 책임"이라는 요구사항이 자연스럽게 살아난다.

## 7. 쓰로틀 상황에서의 추천 설계

이 설계는 throttle에 특히 잘 맞는다.

### 7.1 notify와 sync 분리

서버 push는 `latestSeq` 알림만 보내고, 실제 본문 fetch는 클라이언트가 제어한다.

장점:

- 서버가 fan-out payload 때문에 막히지 않는다.
- 클라이언트는 네트워크 상태에 따라 sync 속도를 조절할 수 있다.

### 7.2 limited range fetch

클라이언트는 한 번에 너무 큰 범위를 요청하지 않는다.

예시:

- `gap=500`이면 한 번에 500개를 받지 않고
- `50`개씩 나눠서 받아온다.

장점:

- 서버 write/read throttle, gateway timeout, 대형 응답 packet 문제를 줄인다.

### 7.3 adaptive backoff

동기화 요청이 timeout 또는 throttle 에러를 받으면:

- 같은 room의 bulk sync 우선순위를 낮춘다.
- 현재 보고 있는 room의 작은 hole 메우기를 우선 유지한다.
- 일정 시간 후 재시도한다.

### 7.4 freshness budget

모든 room을 항상 즉시 최신으로 맞추려 하지 않는다.

예시:

- active room: 1~2초 이내 추격 목표
- background room: 수 초~수십 초 지연 허용

이렇게 해야 쓰로틀 시에도 UX 핵심이 망가지지 않는다.

### 7.5 heartbeat 활용

heartbeat는 단순 keepalive를 넘어서 lightweight sync hint 채널로 활용할 수 있다.

예시:

- 현재 구독 room들의 최신 `latestSeq` 요약
- 클라이언트가 놓친 것으로 보이는 room 개수
- 선택적으로 throttle 또는 backlog 힌트

장점:

- 별도 fan-out 없이 기준점 보정이 가능하다.
- reconnect 후 즉시 full fetch를 하지 않고도 우선순위 결정을 도울 수 있다.

## 8. 추천 프로토콜 초안

### 8.1 서버 push 알림

```json
{
  "type": "chat.tail.updated",
  "roomId": "room-1",
  "latestSeq": 1284,
  "serverTime": 1760000000000
}
```

### 8.1.1 heartbeat head hint 예시

```json
{
  "type": "pong",
  "serverTime": 1760000000000,
  "payload": {
    "roomHeads": [
      { "roomId": "room-1", "latestSeq": 1284 },
      { "roomId": "room-2", "latestSeq": 912 }
    ]
  }
}
```

### 8.2 range fetch 요청

```json
{
  "type": "chat.sync.range",
  "requestId": "req-1",
  "payload": {
    "roomId": "room-1",
    "fromSeq": 1260,
    "toSeq": 1284,
    "limit": 50
  }
}
```

### 8.3 range fetch 응답

```json
{
  "type": "response",
  "requestId": "req-1",
  "payload": {
    "roomId": "room-1",
    "items": [
      { "serverSeq": 1260, "messageId": "m1", "text": "hello" },
      { "serverSeq": 1261, "messageId": "m2", "text": "world" }
    ],
    "latestSeq": 1284,
    "hasMore": true,
    "nextFromSeq": 1262
  }
}
```

## 9. 추천 내부 레이어

- `Connection / Session Layer`
  연결, 세션, reconnect, request-response, hook 수신 담당
- `Mirror State Store`
  room별 `knownLatestSeq`, `appliedLatestSeq`, `holes`, `streamHead`, item state cache 담당
- `Sync Engine`
  우선순위 계산, sync task 큐, round-robin/aging 기반 scheduler, throttle 대응 스케줄링 담당
- `Business Chat Layer`
  `sendMessage()`, `loadMoreHistory()`, `watchRoom()` 같은 상위 API 담당

즉, 기존의 연결 레이어 위에 "미러 상태 + 동기화 엔진"을 얹는 형태가 가장 자연스럽다.

## 10. 이 접근의 장점

- 최종 순서 기준이 명확하다.
- reconnect 이후 재구성이 쉽다.
- 서버 push 부하를 줄일 수 있다.
- 느린 클라이언트와 빠른 클라이언트가 각자 속도로 따라갈 수 있다.
- 쓰로틀 상황에서 우선순위 기반으로 품질 저하를 제어할 수 있다.

## 11. 주의할 점

- `serverSeq`는 room 또는 stream 단위로만 의미를 가져야 한다.
  전역 단일 순번은 확장 비용이 크다.
- 클라이언트가 `latestSeq`만 받고 오래 sync를 안 하면 hole이 커질 수 있다.
- optimistic UI와 authoritative ordering을 섞을 때 교체 규칙을 명확히 해야 한다.
- 범위 fetch 응답도 packet 제한을 넘을 수 있으므로 chunk 응답과 함께 설계해야 한다.
- 클라이언트별 sync 전략 차이 때문에 "보이는 최신성"은 동일하지 않을 수 있다.

## 12. 추천 다음 단계

1. `room-scoped serverSeq`를 기준으로 한 데이터 모델 초안 작성
2. `chat.tail.updated`와 `chat.sync.range` 프로토콜 시안 고정
3. `Mirror State Store`의 상태 전이 다이어그램 작성
4. throttle 상황을 포함한 sync engine 시나리오를 [test-scenarios.md](/Users/dujung/Documents/ServerlessSocket/docs/test-scenarios.md) 에 추가
5. 추후 `mock chat room` 기반 loopback spec으로 실험
