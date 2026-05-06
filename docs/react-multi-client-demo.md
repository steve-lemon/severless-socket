# React Multi Client Demo

`web/` 폴더는 mock 서버에 여러 브라우저 클라이언트를 동시에 연결해 `client-v2` mirror sync 동작을 눈으로 확인하는 React 데모다.

## 목적

- 여러 `SessionClientLayer` 인스턴스가 같은 WebSocket endpoint에 붙는 상황을 확인한다.
- 각 클라이언트가 별도 토큰, 세션, room priority를 가지는 모습을 비교한다.
- `ChatSyncClientV2.onMonitorUpdate()`로 scheduler 상태를 React 화면에 실시간 표시한다.
- 메시지를 보낸 뒤 pending 표시와 confirmed 표시까지 걸린 루프 시간을 timeline에서 확인한다.

## 실행

터미널 하나에서 mock 서버를 켠다.

```bash
npm run start:mock
```

다른 터미널에서 React dev 서버를 켠다.

```bash
npm run web:dev
```

브라우저에서 `http://127.0.0.1:5173`으로 접속한다.

## 화면 구성

- `WebSocket URL`: 기본값은 `ws://127.0.0.1:8787/ws`다.
- `Room ID`: 모든 클라이언트가 watch할 chat room이다.
- `Sync batch`: 한 번의 `chat.sync.range` 요청에서 가져올 최대 항목 수다.
- `동시 sync`: 클라이언트별 sync scheduler가 동시에 처리할 room sync 개수다.
- `Timeline window`: traffic timeline 시간 범위를 조절한다. 최소 `10초`, 최대 `3분`을 지원한다.
- `상세 로그`: `detailedLogging=true`로 debug 로그까지 timeline에 보여준다.
- `활성 room으로 우선 동기화`: 해당 room을 active 상태로 두어 최신 tail sync 우선순위를 높인다.
- `heartbeat`: 반복 이벤트를 timeline에 계속 쌓지 않고, 클라이언트별 최근 heartbeat 상태만 별도 영역에 표시한다.
- `traffic timeline`: queue depth, active sync, pending outbound, sync 필요 room, latency를 최근 시간 흐름에 맞춰 SVG 그래프로 표시한다.
- 차트는 이벤트마다 바로 꺾지 않고, 최신 상태를 짧은 주기로 샘플링해서 부드럽게 흐르도록 그린다.
- 기본 타임 윈도는 `15초`이며, `250ms` 샘플링 기준 약 `60` 포인트를 먼저 보여준다.
- 윈도를 줄이면 더 짧고 민감한 흐름을 볼 수 있고, 늘리면 더 긴 트래픽 패턴을 볼 수 있다.
- 메시지 목록: 최신 메시지가 위쪽에 보이며, 아직 서버 순번이 없는 pending 메시지는 가장 최근 항목으로 우선 표시한다.
- 각 메시지에는 작성자 이름이 작은 메타 텍스트로 함께 표시되며, 데모에서는 `user:valid-demo-a` 같은 내부 id를 `Aurora` 같은 연결 닉네임으로 매핑해서 보여준다.
- 메시지 메타에는 서버 시간 기준 보낸 시각과, 클라이언트가 실제 반영한 시각까지의 차이(`+Nms`)도 함께 표시된다.

## 코드 구조

- [web/src/App.tsx](../web/src/App.tsx): 다중 클라이언트 화면과 runtime lifecycle 관리
- [web/src/styles.css](../web/src/styles.css): 데모 UI 스타일
- [vite.config.ts](../vite.config.ts): Vite root와 package subpath alias 설정
- [tsconfig.web.json](../tsconfig.web.json): React/Vite 전용 타입 체크 설정

## AI 작업 메모

- 웹앱은 패키지 배포물의 핵심 `dist`와 분리되어 있다.
- package subpath import를 실제 소스에 alias하므로 데모는 배포 전 최신 TypeScript 구현을 직접 사용한다.
- 데모 UI의 timeline도 [src/core/time.ts](../src/core/time.ts)의 `nowMs()`를 사용한다.
- `nowMs()`는 초기 연결 시 받은 `serverTime`으로 오프셋이 보정되므로, 메시지 메타 시각도 서버 기준으로 비교할 수 있다.
- 메시지 메타 시각은 절대 시간이 아니라 `N초 전`, `N분 전`, `N시간 전`, `N일 전` 형식의 상대 시각으로 표시한다.
- 실시간 송신으로 확인된 메시지에만 상대 시각 뒤에 `+Nms` 지연 시간을 함께 표시한다.
- 각 클라이언트 카드에는 현재 `sessionId`와 활성 `connectionId`가 함께 보이며, 저수준 `forceCloseConnection()` 유틸리티로 현재 연결만 강제로 종료해 자동 재연결과 후속 sync 복구를 실험할 수 있다.
- 각 클라이언트 카드에는 mock fault panel이 있어 `지연`, `pong 누락`, `tail hook 누락`, `다음 요청 강제 close`를 현재 연결에 주입할 수 있다.
- traffic timeline에는 연결 전환 시점이 세로선으로 표시되며, 빨간 선은 연결 종료, 초록 선은 재연결 성공을 의미한다.
- 최신순 메시지 정렬, heartbeat 상태 압축, traffic timeline 좌표 계산 규칙은 [src/web-demo-ui.ts](../src/web-demo-ui.ts)에 둔다.
- React 쪽에서는 최신 traffic 상태를 ref에 누적하고, 고정 주기 샘플링으로 차트를 흘려 보낸다.
- 데모 기능을 늘릴 때도 클라이언트 프로토콜 로직은 `SessionClientLayer` 또는 `ChatSyncClientV2` 내부에 두고, React 컴포넌트는 상태 표시와 사용자 입력에 집중시키는 편이 좋다.
