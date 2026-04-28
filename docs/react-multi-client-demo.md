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
- `상세 로그`: `detailedLogging=true`로 debug 로그까지 timeline에 보여준다.
- `활성 room으로 우선 동기화`: 해당 room을 active 상태로 두어 최신 tail sync 우선순위를 높인다.
- `heartbeat`: 반복 이벤트를 timeline에 계속 쌓지 않고, 클라이언트별 최근 heartbeat 상태만 별도 영역에 표시한다.
- 메시지 목록: 최신 메시지가 위쪽에 보이며, 아직 서버 순번이 없는 pending 메시지는 가장 최근 항목으로 우선 표시한다.

## 코드 구조

- [web/src/App.tsx](../web/src/App.tsx): 다중 클라이언트 화면과 runtime lifecycle 관리
- [web/src/styles.css](../web/src/styles.css): 데모 UI 스타일
- [vite.config.ts](../vite.config.ts): Vite root와 package subpath alias 설정
- [tsconfig.web.json](../tsconfig.web.json): React/Vite 전용 타입 체크 설정

## AI 작업 메모

- 웹앱은 패키지 배포물의 핵심 `dist`와 분리되어 있다.
- package subpath import를 실제 소스에 alias하므로 데모는 배포 전 최신 TypeScript 구현을 직접 사용한다.
- 데모 UI의 timeline도 [src/core/time.ts](../src/core/time.ts)의 `nowMs()`를 사용한다.
- 최신순 메시지 정렬과 heartbeat 상태 압축 규칙은 [src/web-demo-ui.ts](../src/web-demo-ui.ts)에 둔다.
- 데모 기능을 늘릴 때도 클라이언트 프로토콜 로직은 `SessionClientLayer` 또는 `ChatSyncClientV2` 내부에 두고, React 컴포넌트는 상태 표시와 사용자 입력에 집중시키는 편이 좋다.
