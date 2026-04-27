export type ScenarioCategory =
  | "auth"
  | "session"
  | "connection"
  | "messaging"
  | "chunking"
  | "reliability"
  | "multi-client";

export type AutomationLevel = "now" | "mock-ready" | "future";

export interface VerificationMethod {
  automationLevel: AutomationLevel;
  mockServerRequired: boolean;
  specStrategy: string;
  assertions: string[];
}

export interface TestScenario {
  id: string;
  title: string;
  category: ScenarioCategory;
  goal: string;
  preconditions: string[];
  steps: string[];
  expectedResults: string[];
  observables: string[];
  verification: VerificationMethod;
}

export const TEST_SCENARIOS: TestScenario[] = [
  {
    id: "AUTH-001",
    title: "기발급 토큰으로 세션 생성",
    category: "auth",
    goal: "클라이언트가 기발급 토큰을 사용해 인증 후 세션을 생성한다.",
    preconditions: [
      "mock 서버가 실행 중이다.",
      "유효한 auth token fixture가 준비되어 있다.",
      "클라이언트는 아직 세션을 가지지 않는다."
    ],
    steps: [
      "클라이언트가 웹소켓 연결을 생성한다.",
      "연결 직후 session.init 메시지에 auth token을 포함해 전송한다.",
      "서버 응답을 수신한다."
    ],
    expectedResults: [
      "connected 이벤트가 발생한다.",
      "session.created 응답이 반환된다.",
      "세션 ID가 저장된다.",
      "연결 ID와 세션 ID는 서로 다른 값이다."
    ],
    observables: ["connectionId", "sessionId", "session.created", "connected event"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "인증 허용/거부를 제어할 수 있는 auth-aware mock 서버로 통합 테스트",
      assertions: [
        "세션 생성 응답이 온다.",
        "sessionId가 UUID 형식이다.",
        "client state가 authenticated/session-active로 전이된다."
      ]
    }
  },
  {
    id: "AUTH-002",
    title: "유효하지 않은 토큰으로 세션 생성 거절",
    category: "auth",
    goal: "인증 실패와 연결 실패를 구분한다.",
    preconditions: [
      "mock 서버가 인증 거절 응답을 줄 수 있어야 한다.",
      "유효하지 않은 auth token fixture가 준비되어 있다."
    ],
    steps: [
      "클라이언트가 연결한다.",
      "session.init에 잘못된 auth token을 포함해 전송한다.",
      "서버의 에러 또는 인증 거절 응답을 기다린다."
    ],
    expectedResults: [
      "세션이 생성되지 않는다.",
      "인증 실패 에러가 노출된다.",
      "세션 만료와 다른 에러 코드가 사용된다."
    ],
    observables: ["error event", "auth rejection code", "absence of sessionId"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "인증 실패 fixture를 가진 mock 서버로 에러 분기 테스트",
      assertions: [
        "session.created가 오지 않는다.",
        "AuthRejectedError 또는 동등한 에러 코드가 발생한다."
      ]
    }
  },
  {
    id: "AUTH-003",
    title: "세션 복구 시 토큰 재검증",
    category: "auth",
    goal: "재연결 시에도 세션 복구가 현재 유저 토큰에 종속됨을 검증한다.",
    preconditions: [
      "기존 세션이 생성되어 있다.",
      "세션 복구 단계에서 토큰을 다시 검증하는 서버 정책이 있다."
    ],
    steps: [
      "기존 세션의 연결을 종료한다.",
      "동일 sessionId로 session.resume을 시도한다.",
      "만료되었거나 다른 유저의 토큰으로 복구를 시도한다."
    ],
    expectedResults: [
      "세션 탈취 시도가 거절된다.",
      "auth.rejected 또는 session.resume_rejected가 반환된다.",
      "이전 세션은 다른 유저에게 귀속되지 않는다."
    ],
    observables: ["sessionId", "auth rejection", "resume rejection reason"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "유저 귀속 세션 fixture 기반 재검증 통합 테스트",
      assertions: [
        "다른 유저 토큰으로는 동일 sessionId 복구가 불가능하다.",
        "에러 코드가 인증 실패인지 세션 만료인지 구분된다."
      ]
    }
  },
  {
    id: "SESS-001",
    title: "연결 재수립 후 세션 복구",
    category: "session",
    goal: "물리 연결이 끊겨도 동일 세션을 복구한다.",
    preconditions: [
      "유효 세션이 이미 생성되어 있다.",
      "세션 저장소가 sessionId를 보관하고 있다."
    ],
    steps: [
      "기존 연결을 비정상 종료한다.",
      "클라이언트가 자동 재연결을 시작한다.",
      "session.resume에 기존 sessionId와 auth token을 포함해 전송한다."
    ],
    expectedResults: [
      "새 connectionId가 발급된다.",
      "이전 sessionId가 유지된다.",
      "session.resumed 응답이 수신된다.",
      "종료된 기존 연결은 재사용되지 않는다."
    ],
    observables: ["old connectionId", "new connectionId", "sessionId", "session.resumed"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "강제 소켓 종료 후 재연결 통합 테스트",
      assertions: [
        "new connectionId !== old connectionId",
        "resumed sessionId === previous sessionId",
        "reconnected/session:restored 이벤트가 순서대로 발생한다."
      ]
    }
  },
  {
    id: "SESS-002",
    title: "세션 복구 실패 후 새 세션 생성 여부 결정",
    category: "session",
    goal: "만료된 세션 복구 실패 시 fallback 정책을 검증한다.",
    preconditions: [
      "만료되었거나 존재하지 않는 sessionId가 저장되어 있다.",
      "fallback policy가 new-session 또는 fail-fast로 정해져 있다."
    ],
    steps: [
      "클라이언트가 session.resume을 시도한다.",
      "서버가 resume_rejected를 반환한다.",
      "정책에 따라 새 세션 생성 또는 종료를 수행한다."
    ],
    expectedResults: [
      "정책이 new-session이면 session.init으로 전환한다.",
      "정책이 fail-fast면 사용자에게 세션 만료를 알린다."
    ],
    observables: ["session.resume_rejected", "fallback transition", "error/state event"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "만료 세션 fixture와 fallback 모드별 파라미터 테스트",
      assertions: [
        "정책별 상태 전이가 일관된다.",
        "세션 복구 실패와 인증 실패를 구분한다."
      ]
    }
  },
  {
    id: "CONN-001",
    title: "기본 연결과 heartbeat 유지",
    category: "connection",
    goal: "기본 연결 및 ping/pong 유지 동작을 검증한다.",
    preconditions: [
      "mock 서버가 실행 중이다.",
      "클라이언트 heartbeat가 활성화되어 있다."
    ],
    steps: [
      "클라이언트가 연결하고 세션을 생성한다.",
      "heartbeat interval이 지나도록 대기한다.",
      "ping/pong 교환을 수집한다."
    ],
    expectedResults: [
      "heartbeat:sent 이벤트가 발생한다.",
      "pong 응답이 timeout 이내 도착한다.",
      "연결이 idle timeout 전에 유지된다."
    ],
    observables: ["ping", "pong", "heartbeat:sent", "connection state"],
    verification: {
      automationLevel: "now",
      mockServerRequired: true,
      specStrategy: "mock 서버 대상으로 소켓 통합 테스트",
      assertions: [
        "session.created 이후 pong이 수신된다.",
        "heartbeat timeout 에러가 발생하지 않는다."
      ]
    }
  },
  {
    id: "CONN-002",
    title: "최대 연결 수명 이전 proactive reconnect",
    category: "connection",
    goal: "서버의 max lifetime 도달 전에 선제 재연결한다.",
    preconditions: [
      "클라이언트 proactive reconnect 옵션이 활성화되어 있다.",
      "mock 서버 max lifetime을 짧게 설정할 수 있다."
    ],
    steps: [
      "짧은 max lifetime 환경에서 연결한다.",
      "클라이언트가 lifetime 임계 시점 전에 재연결을 시작한다.",
      "세션 복구 후 새 연결을 활성 연결로 승격한다."
    ],
    expectedResults: [
      "서버 강제 종료 전에 새 연결이 준비된다.",
      "메시지 유실 없이 active connection이 전환된다."
    ],
    observables: ["proactive reconnect event", "old/new connectionId", "message continuity"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "lifetime 축소 mock + 재연결 이벤트 기반 통합 테스트",
      assertions: [
        "서버 close code 4001 이전에 새 연결이 만들어진다.",
        "세션 ID는 유지된다."
      ]
    }
  },
  {
    id: "CONN-003",
    title: "primary 연결 장애 시 standby 승격",
    category: "connection",
    goal: "다중 연결 구성에서 primary 장애 후 standby를 승격한다.",
    preconditions: [
      "하나의 클라이언트가 primary와 standby 연결을 모두 유지하고 있다.",
      "두 연결은 동일 sessionId에 속한다."
    ],
    steps: [
      "primary 연결을 강제로 종료한다.",
      "클라이언트가 standby를 active writer로 승격한다.",
      "이후 메시지 송신을 계속 시도한다."
    ],
    expectedResults: [
      "동시에 둘 이상의 primary는 존재하지 않는다.",
      "승격 이후 메시지 송신이 지속된다.",
      "sessionId는 유지되고 connectionId만 바뀐다."
    ],
    observables: ["connection role", "active writer", "sessionId", "new connectionId"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "멀티 연결 상태 머신 기반 통합 테스트",
      assertions: [
        "role-changed 이벤트가 발생한다.",
        "승격 이후 전송은 새 primary 하나만 사용한다."
      ]
    }
  },
  {
    id: "MSG-001",
    title: "request-response 기본 성공",
    category: "messaging",
    goal: "요청-응답 경로의 상관관계와 데이터 전달을 검증한다.",
    preconditions: [
      "세션이 활성 상태다.",
      "요청 timeout이 설정되어 있다."
    ],
    steps: [
      "클라이언트가 request 메시지를 보낸다.",
      "requestId로 응답을 기다린다.",
      "응답 payload를 해석한다."
    ],
    expectedResults: [
      "response가 동일 requestId로 반환된다.",
      "응답 payload가 예상 값과 일치한다.",
      "timeout 없이 promise가 resolve된다."
    ],
    observables: ["requestId", "response payload", "promise resolution"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "request-response mock flow 통합 테스트",
      assertions: [
        "requestId 상관관계가 유지된다.",
        "response payload가 정확하다."
      ]
    }
  },
  {
    id: "MSG-002",
    title: "채널 구독 후 publish fan-out",
    category: "multi-client",
    goal: "여러 클라이언트 간 채널 broadcast를 검증한다.",
    preconditions: [
      "동일 채널에 붙을 수 있는 두 개 이상의 클라이언트가 있다.",
      "각 클라이언트가 세션을 보유한다."
    ],
    steps: [
      "클라이언트 A와 B가 같은 채널을 subscribe한다.",
      "클라이언트 A가 채널에 publish한다.",
      "클라이언트 B의 수신 이벤트를 확인한다."
    ],
    expectedResults: [
      "B는 channel.message를 수신한다.",
      "A는 published ack를 수신한다.",
      "메시지 발신 세션 정보가 메타데이터에 포함된다."
    ],
    observables: ["subscribed", "published", "channel.message", "fromSessionId"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "멀티 소켓 fan-out 통합 테스트",
      assertions: [
        "B receives message exactly once in basic path",
        "A receives publish confirmation"
      ]
    }
  },
  {
    id: "PACK-001",
    title: "4KB 이하 텍스트는 단일 패킷으로 전송",
    category: "messaging",
    goal: "작은 텍스트 payload는 chunk 없이 단일 패킷으로 처리한다.",
    preconditions: [
      "maxPacketBytes가 기본값 4096이다.",
      "클라이언트에 auto-chunk 기능이 활성화되어 있다."
    ],
    steps: [
      "4096 bytes 이하 텍스트 payload를 send/request 한다.",
      "송신 직전 패킷 생성 결과를 관찰한다."
    ],
    expectedResults: [
      "chunk 전송 경로가 사용되지 않는다.",
      "단일 message frame만 전송된다."
    ],
    observables: ["serialized packet size", "sent frame count", "absence of chunk metadata"],
    verification: {
      automationLevel: "future",
      mockServerRequired: false,
      specStrategy: "순수 단위 테스트로 packetizer 결정 로직 검증",
      assertions: [
        "frame count === 1",
        "serialized size <= maxPacketBytes"
      ]
    }
  },
  {
    id: "PACK-002",
    title: "4KB 초과 텍스트는 자동 chunk 분할",
    category: "chunking",
    goal: "큰 텍스트는 자동으로 chunk 전송 경로를 사용한다.",
    preconditions: [
      "maxPacketBytes가 4096으로 설정되어 있다.",
      "chunkPayloadBytes가 테스트 가능한 값으로 설정되어 있다."
    ],
    steps: [
      "4096 bytes 초과 텍스트 payload를 전송한다.",
      "클라이언트가 이를 chunk 목록으로 분할한다.",
      "모든 chunk를 순서대로 서버에 전송한다."
    ],
    expectedResults: [
      "각 chunk는 maxPacketBytes 이하다.",
      "chunkIndex와 totalChunks가 정확하다.",
      "수신 측에서 원문이 복원된다."
    ],
    observables: ["chunk count", "chunkIndex", "totalChunks", "reconstructed text"],
    verification: {
      automationLevel: "now",
      mockServerRequired: true,
      specStrategy: "현재 mock 서버의 auto chunk 응답 spec + 향후 클라이언트 packetizer unit/integration 테스트",
      assertions: [
        "각 frame size <= maxPacketBytes",
        "join(chunks) === original text"
      ]
    }
  },
  {
    id: "PACK-003",
    title: "제한 초과 단일 입력 패킷 거절",
    category: "chunking",
    goal: "분할되지 않은 oversized 패킷을 서버가 거절한다.",
    preconditions: [
      "maxPacketBytes가 4096이다.",
      "클라이언트 또는 테스트 소켓이 raw oversized frame을 보낼 수 있다."
    ],
    steps: [
      "4096 bytes 초과 단일 프레임을 서버에 보낸다.",
      "서버 에러 응답을 확인한다."
    ],
    expectedResults: [
      "packet.too_large 에러가 반환된다.",
      "세션이 생성되지 않거나 메시지가 처리되지 않는다."
    ],
    observables: ["error code", "error message", "absence of downstream success event"],
    verification: {
      automationLevel: "now",
      mockServerRequired: true,
      specStrategy: "mock 서버 raw socket 통합 테스트",
      assertions: [
        "error.payload.code === packet.too_large",
        "success response is absent"
      ]
    }
  },
  {
    id: "PACK-004",
    title: "역순 및 중복 chunk 재조립",
    category: "chunking",
    goal: "out-of-order 및 duplicate chunk를 안전하게 처리한다.",
    preconditions: [
      "chunk 재조립 로직이 구현되어 있다.",
      "동일 transferId로 chunk 순서를 임의로 제어할 수 있다."
    ],
    steps: [
      "같은 transferId의 chunk를 역순으로 전송한다.",
      "일부 chunk를 중복 전송한다.",
      "재조립 완료 이벤트를 기다린다."
    ],
    expectedResults: [
      "원문이 정확히 복원된다.",
      "중복 chunk로 인해 결과가 손상되지 않는다.",
      "최종 checksum이 원문과 일치한다."
    ],
    observables: ["chunkIndex", "transferId", "reconstructed text", "checksum"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "chunk assembler 단위 테스트 + socket 통합 테스트",
      assertions: [
        "join(assembled chunks) === original text",
        "duplicate chunk count does not change final payload"
      ]
    }
  },
  {
    id: "RELY-001",
    title: "ack-required 메시지의 ack 수신",
    category: "reliability",
    goal: "ack-required 모드에서 ack 수신과 후속 처리 흐름을 검증한다.",
    preconditions: [
      "세션이 활성 상태다.",
      "메시지 전송 옵션이 ack-required다."
    ],
    steps: [
      "ack-required 모드로 request 또는 send를 호출한다.",
      "ack를 기다린다.",
      "이후 response 또는 완료 상태를 확인한다."
    ],
    expectedResults: [
      "ack가 timeout 전에 도착한다.",
      "ack와 response가 올바른 requestId를 공유한다."
    ],
    observables: ["ack", "response", "requestId", "timing"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "ack + response 순서 통합 테스트",
      assertions: [
        "ack arrives before timeout",
        "response correlation is preserved"
      ]
    }
  },
  {
    id: "RELY-002",
    title: "재연결 중 pending queue 유지",
    category: "reliability",
    goal: "일시적 연결 손실 동안 보류 메시지를 유지한다.",
    preconditions: [
      "pending queue 기능이 활성화되어 있다.",
      "전송 중 연결이 끊어질 수 있는 환경이 있다."
    ],
    steps: [
      "메시지 전송 직후 연결을 강제 종료한다.",
      "클라이언트가 재연결 후 보류 메시지를 재전송한다.",
      "중복 처리 방지 키를 함께 사용한다."
    ],
    expectedResults: [
      "메시지는 유실되지 않는다.",
      "중복 전송이 발생해도 dedupe key로 안전하게 처리 가능하다."
    ],
    observables: ["pending queue length", "retry attempt", "dedupe key", "final ack/response"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "강제 단절 + 재전송 통합 테스트",
      assertions: [
        "message eventually succeeds or exhausts retries deterministically",
        "retry count follows policy"
      ]
    }
  },
  {
    id: "RELY-003",
    title: "close code 기반 재연결 분기",
    category: "reliability",
    goal: "연결 종료 원인에 따라 재연결 허용 여부를 분기한다.",
    preconditions: [
      "클라이언트가 close code 정책을 알고 있다.",
      "mock 서버가 close code를 제어할 수 있다."
    ],
    steps: [
      "idle timeout, auth failed, protocol violation close를 각각 발생시킨다.",
      "클라이언트의 후속 동작을 관찰한다."
    ],
    expectedResults: [
      "idle timeout은 재연결 후보로 처리된다.",
      "auth failed는 즉시 재연결하지 않는다.",
      "protocol violation은 fail-fast 처리할 수 있다."
    ],
    observables: ["close code", "retry decision", "state transition", "error code"],
    verification: {
      automationLevel: "future",
      mockServerRequired: true,
      specStrategy: "close code 테이블 기반 파라미터 통합 테스트",
      assertions: [
        "close code별 retryable 판단이 정책과 일치한다.",
        "재연결 여부가 결정적이다."
      ]
    }
  }
];
