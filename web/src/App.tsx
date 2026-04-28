import {
  type CSSProperties,
  type Dispatch,
  type FormEvent,
  type ReactElement,
  type SetStateAction,
  startTransition,
  useDeferredValue,
  useEffect,
  useRef,
  useState
} from "react";

import { SessionClientLayer, type ClientDiagnosticLog, type SessionMonitorEvent } from "serverless-socket/client-v1";
import {
  ChatSyncClientV2,
  type ChatRoomSnapshot,
  type ChatSyncEvent,
  type ChatSyncMetric,
  type ChatSyncMonitorSnapshot,
  type SyncPriority
} from "serverless-socket/client-v2";
import { nowMs } from "../../src/core/time.js";
import {
  createDemoHeartbeatView,
  isDemoHeartbeatEvent,
  latestFirstChatItems,
  type DemoHeartbeatView
} from "../../src/web-demo-ui.js";

type ClientStatus = "idle" | "connecting" | "watching" | "connected" | "error";

interface DemoClientConfig {
  id: string;
  label: string;
  token: string;
  priority: SyncPriority;
  accent: string;
}

interface TimelineItem {
  id: string;
  at: number;
  label: string;
  detail: string;
  tone: "info" | "ok" | "warn" | "error";
}

interface RuntimeRef {
  session: SessionClientLayer;
  sync: ChatSyncClientV2;
  disposers: Array<() => void>;
}

const DEFAULT_WS_URL = "ws://127.0.0.1:8787/ws";
const DEFAULT_ROOM_ID = "demo-room";

const INITIAL_CLIENTS: DemoClientConfig[] = [
  { id: "client-a", label: "Aurora", token: "valid-demo-a", priority: 0, accent: "#0e7490" },
  { id: "client-b", label: "Breeze", token: "valid-demo-b", priority: 1, accent: "#c2410c" },
  { id: "client-c", label: "Cedar", token: "valid-demo-c", priority: 2, accent: "#166534" }
];

export function App(): ReactElement {
  const [wsUrl, setWsUrl] = useState(() => getQueryValue("wsUrl") ?? DEFAULT_WS_URL);
  const [roomId, setRoomId] = useState(() => getQueryValue("roomId") ?? DEFAULT_ROOM_ID);
  const [clients, setClients] = useState(INITIAL_CLIENTS);
  const [demoEnabled, setDemoEnabled] = useState(true);
  const [runKey, setRunKey] = useState(0);
  const [syncBatchSize, setSyncBatchSize] = useState(25);
  const [maxConcurrentSyncs, setMaxConcurrentSyncs] = useState(2);
  const [detailedLogging, setDetailedLogging] = useState(false);

  function restart(): void {
    setDemoEnabled(true);
    setRunKey((current) => current + 1);
  }

  function addClient(): void {
    setClients((current) => {
      const nextNumber = current.length + 1;
      return [
        ...current,
        {
          id: `client-${createUiId()}`,
          label: `Client ${nextNumber}`,
          token: `valid-demo-${nextNumber}`,
          priority: Math.min(4, nextNumber % 5) as SyncPriority,
          accent: pickAccent(nextNumber)
        }
      ];
    });
  }

  return (
    <main className="shell">
      <section className="hero">
        <div>
          <p className="eyebrow">ServerlessSocket Lab</p>
          <h1>다중 React 클라이언트 동기화 실험실</h1>
          <p className="heroText">
            하나의 mock WebSocket 서버에 여러 브라우저 클라이언트를 붙여 `client-v1` 세션 레이어와
            `client-v2` mirror sync 엔진이 어떻게 채팅 상태를 맞추는지 관찰합니다.
          </p>
        </div>
        <div className="heroCard">
          <span>실행 순서</span>
          <strong>mock 서버 + web dev 서버</strong>
          <code>npm run start:mock</code>
          <code>npm run web:dev</code>
        </div>
      </section>

      <section className="controlDeck" aria-label="demo controls">
        <label>
          WebSocket URL
          <input value={wsUrl} onChange={(event) => setWsUrl(event.target.value)} />
        </label>
        <label>
          Room ID
          <input value={roomId} onChange={(event) => setRoomId(event.target.value)} />
        </label>
        <label>
          Sync batch
          <input
            type="number"
            min="1"
            max="100"
            value={syncBatchSize}
            onChange={(event) => setSyncBatchSize(Number(event.target.value))}
          />
        </label>
        <label>
          동시 sync
          <input
            type="number"
            min="1"
            max="6"
            value={maxConcurrentSyncs}
            onChange={(event) => setMaxConcurrentSyncs(Number(event.target.value))}
          />
        </label>
        <label className="checkLine">
          <input
            type="checkbox"
            checked={detailedLogging}
            onChange={(event) => setDetailedLogging(event.target.checked)}
          />
          상세 로그
        </label>
        <div className="buttonLine">
          <button type="button" className="primary" onClick={restart}>
            시작 / 재시작
          </button>
          <button type="button" onClick={() => setDemoEnabled(false)}>
            모두 중지
          </button>
          <button type="button" onClick={addClient}>
            클라이언트 추가
          </button>
        </div>
      </section>

      <section className="clientGrid" aria-label="client panels">
        {clients.map((client) => (
          <ClientPanel
            key={client.id}
            config={client}
            enabled={demoEnabled}
            runKey={runKey}
            wsUrl={wsUrl}
            roomId={roomId}
            syncBatchSize={syncBatchSize}
            maxConcurrentSyncs={maxConcurrentSyncs}
            detailedLogging={detailedLogging}
          />
        ))}
      </section>
    </main>
  );
}

function ClientPanel({
  config,
  enabled,
  runKey,
  wsUrl,
  roomId,
  syncBatchSize,
  maxConcurrentSyncs,
  detailedLogging
}: {
  config: DemoClientConfig;
  enabled: boolean;
  runKey: number;
  wsUrl: string;
  roomId: string;
  syncBatchSize: number;
  maxConcurrentSyncs: number;
  detailedLogging: boolean;
}): ReactElement {
  const runtimeRef = useRef<RuntimeRef | undefined>(undefined);
  const activeRef = useRef(true);
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState<ClientStatus>("idle");
  const [error, setError] = useState<string>();
  const [sessionLabel, setSessionLabel] = useState("no-session");
  const [room, setRoom] = useState<ChatRoomSnapshot>();
  const [monitor, setMonitor] = useState<ChatSyncMonitorSnapshot>();
  const [draft, setDraft] = useState(() => `hello from ${config.label}`);
  const [sending, setSending] = useState(false);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [heartbeat, setHeartbeat] = useState<DemoHeartbeatView>(() => createDemoHeartbeatView());
  const deferredTimeline = useDeferredValue(timeline);

  useEffect(() => {
    activeRef.current = active;
    runtimeRef.current?.sync.setRoomActivity(roomId, active);
  }, [active, roomId]);

  useEffect(() => {
    if (!enabled) {
      disposeRuntime(runtimeRef.current);
      runtimeRef.current = undefined;
      setStatus("idle");
      setHeartbeat(createDemoHeartbeatView("stopped"));
      appendTimeline(setTimeline, "stopped", "사용자 요청으로 연결을 정리했습니다.", "warn");
      return;
    }

    let disposed = false;
    setError(undefined);
    setRoom(undefined);
    setMonitor(undefined);
    setStatus("connecting");
    setHeartbeat(createDemoHeartbeatView("waiting"));

    const session = new SessionClientLayer({
      url: wsUrl,
      authToken: config.token,
      clientKind: "browser",
      heartbeatIntervalMs: 5_000,
      heartbeatTimeoutMs: 2_500,
      requestTimeoutMs: 4_000,
      recoveryTimeoutMs: 10_000,
      reconnect: true,
      detailedLogging,
      onEvent: (event) => {
        const snapshot = session.getSnapshot();
        setSessionLabel(snapshot.sessionId ? shortId(snapshot.sessionId) : "handshake");
        if (isDemoHeartbeatEvent(event.type)) {
          setHeartbeat(createDemoHeartbeatView(event.type, event.at));
          if (event.type !== "heartbeat.timeout") {
            return;
          }
        }
        appendTimeline(setTimeline, event.type, describeSessionEvent(event), eventTone(event.type));
      },
      onMetric: (metric) => {
        if (metric.name === "request.duration_ms" || metric.name === "connect.latency_ms") {
          appendTimeline(setTimeline, metric.name, `${Math.round(metric.value)}ms`, "ok");
        }
      },
      logger: (entry) => {
        if (entry.level === "warn" || entry.level === "error" || detailedLogging) {
          appendTimeline(setTimeline, entry.event, describeLog(entry), logTone(entry.level));
        }
      }
    });

    const sync = new ChatSyncClientV2(session, {
      syncBatchSize,
      maxConcurrentSyncs,
      detailedLogging,
      onMonitorUpdate: (update) => {
        startTransition(() => {
          setMonitor(update.snapshot);
        });
      },
      onSyncEvent: (event) => {
        appendTimeline(setTimeline, event.type, describeSyncEvent(event), syncEventTone(event.type));
      },
      onSyncMetric: (metric) => {
        if (metric.name.startsWith("message.loop")) {
          appendTimeline(setTimeline, metric.name, `${Math.round(metric.value)}ms`, "ok");
        }
      },
      logger: (entry) => {
        if (entry.level === "warn" || entry.level === "error" || detailedLogging) {
          appendTimeline(setTimeline, entry.event, describeLog(entry), logTone(entry.level));
        }
      }
    });

    const runtime: RuntimeRef = {
      session,
      sync,
      disposers: [
        sync.onRoomUpdated((snapshot) => {
          if (snapshot.roomId !== roomId) {
            return;
          }
          startTransition(() => {
            setRoom(snapshot);
          });
        })
      ]
    };
    runtimeRef.current = runtime;

    void (async () => {
      try {
        await session.connect();
        if (disposed) {
          return;
        }

        setStatus("watching");
        const firstSnapshot = await sync.watchRoom(roomId, {
          priority: config.priority,
          isActive: activeRef.current
        });
        if (disposed) {
          return;
        }

        setRoom(firstSnapshot);
        setStatus("connected");
      } catch (caught) {
        if (disposed) {
          return;
        }

        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        setStatus("error");
        appendTimeline(setTimeline, "boot.failed", message, "error");
      }
    })();

    return () => {
      disposed = true;
      disposeRuntime(runtime);
    };
  }, [
    config.priority,
    config.token,
    detailedLogging,
    enabled,
    maxConcurrentSyncs,
    roomId,
    runKey,
    syncBatchSize,
    wsUrl
  ]);

  async function sendMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !runtimeRef.current) {
      return;
    }

    setSending(true);
    try {
      await runtimeRef.current.sync.sendMessage(roomId, text);
      setDraft("");
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      appendTimeline(setTimeline, "send.failed", message, "error");
    } finally {
      setSending(false);
    }
  }

  const confirmed = room?.items.filter((item) => item.state === "confirmed").length ?? 0;
  const pending = room?.items.filter((item) => item.state === "pending").length ?? 0;
  const visibleMessages = latestFirstChatItems(room?.items ?? []);

  return (
    <article className="clientCard" style={{ "--accent": config.accent } as CSSProperties}>
      <header className="clientHeader">
        <div>
          <p className="clientKicker">priority {config.priority}</p>
          <h2>{config.label}</h2>
        </div>
        <StatusPill status={status} />
      </header>

      <dl className="stats">
        <div>
          <dt>session</dt>
          <dd>{sessionLabel}</dd>
        </div>
        <div>
          <dt>latest</dt>
          <dd>{room?.knownLatestSeq ?? 0}</dd>
        </div>
        <div>
          <dt>applied</dt>
          <dd>{room?.appliedLatestSeq ?? 0}</dd>
        </div>
        <div>
          <dt>pending</dt>
          <dd>{pending}</dd>
        </div>
      </dl>

      <div className="monitorStrip">
        <span>queue {monitor?.queueDepth ?? 0}</span>
        <span>active sync {monitor?.activeSyncs ?? 0}</span>
        <span>needs {monitor?.roomsNeedingSync ?? 0}</span>
        <span>max {monitor?.maxConcurrentSyncs ?? maxConcurrentSyncs}</span>
      </div>

      <div className={`heartbeatStrip ${heartbeat.tone}`}>
        <span>heartbeat</span>
        <strong>{heartbeat.label}</strong>
        <small>
          {heartbeat.detail} · {formatClock(heartbeat.at)}
        </small>
      </div>

      <label className="activeToggle">
        <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
        활성 room으로 우선 동기화
      </label>

      <form className="sendLine" onSubmit={sendMessage}>
        <input
          value={draft}
          placeholder={`${config.label} 메시지 입력`}
          onChange={(event) => setDraft(event.target.value)}
          disabled={status !== "connected" || sending}
        />
        <button type="submit" disabled={status !== "connected" || sending || !draft.trim()}>
          보내기
        </button>
      </form>

      {error ? <p className="errorBox">{error}</p> : null}

      <section className="messageList" aria-label={`${config.label} messages`}>
        {visibleMessages.map((item) => (
          <div className={`message message-${item.state ?? "confirmed"}`} key={`${item.serverSeq}:${item.clientMessageId}`}>
            <span>#{item.serverSeq || "..."}</span>
            <p>{item.text}</p>
            <small>{item.authorId.replace("user:", "")}</small>
          </div>
        ))}
        {confirmed === 0 && pending === 0 ? <p className="empty">아직 표시된 메시지가 없습니다.</p> : null}
      </section>

      <section className="timeline" aria-label={`${config.label} timeline`}>
        {deferredTimeline.slice(0, 7).map((item) => (
          <div className={`timelineItem ${item.tone}`} key={item.id}>
            <span>{formatClock(item.at)}</span>
            <strong>{item.label}</strong>
            <p>{item.detail}</p>
          </div>
        ))}
      </section>
    </article>
  );
}

function StatusPill({ status }: { status: ClientStatus }): ReactElement {
  return <span className={`status status-${status}`}>{status}</span>;
}

function disposeRuntime(runtime: RuntimeRef | undefined): void {
  if (!runtime) {
    return;
  }

  for (const dispose of runtime.disposers) {
    dispose();
  }
  runtime.sync.dispose();
  void runtime.session.disconnect();
}

function appendTimeline(
  setTimeline: Dispatch<SetStateAction<TimelineItem[]>>,
  label: string,
  detail: string,
  tone: TimelineItem["tone"]
): void {
  setTimeline((current) => [
    {
      id: createUiId(),
      at: nowMs(),
      label,
      detail,
      tone
    },
    ...current
  ].slice(0, 24));
}

function getQueryValue(name: string): string | undefined {
  const value = new URLSearchParams(window.location.search).get(name);
  return value?.trim() || undefined;
}

function pickAccent(seed: number): string {
  const accents = ["#0e7490", "#c2410c", "#166534", "#b45309", "#334155"];
  return accents[seed % accents.length] ?? accents[0];
}

function createUiId(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `ui-${nowMs()}-${Math.random().toString(16).slice(2)}`;
}

function shortId(value: string): string {
  return value.length > 10 ? `${value.slice(0, 4)}...${value.slice(-4)}` : value;
}

function formatClock(value: number): string {
  return new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(value);
}

function describeSessionEvent(event: SessionMonitorEvent): string {
  if (event.action) {
    return `${event.action}${event.requestId ? ` / ${shortId(event.requestId)}` : ""}`;
  }
  if (event.sessionId) {
    return shortId(event.sessionId);
  }
  return event.details ? JSON.stringify(event.details) : "session lifecycle";
}

function describeSyncEvent(event: ChatSyncEvent): string {
  if (event.details?.serverSeq) {
    return `seq ${String(event.details.serverSeq)}`;
  }
  if (event.details?.latestSeq) {
    return `latest ${String(event.details.latestSeq)}`;
  }
  return event.roomId;
}

function describeLog(entry: ClientDiagnosticLog): string {
  return entry.details ? JSON.stringify(entry.details).slice(0, 120) : entry.source;
}

function eventTone(type: SessionMonitorEvent["type"]): TimelineItem["tone"] {
  if (type.endsWith("failed") || type === "heartbeat.timeout") {
    return "error";
  }
  if (type.endsWith("succeeded") || type.endsWith("completed")) {
    return "ok";
  }
  if (type === "request.retrying" || type === "connection.closed") {
    return "warn";
  }
  return "info";
}

function syncEventTone(type: ChatSyncEvent["type"]): TimelineItem["tone"] {
  if (type.endsWith("failed")) {
    return "error";
  }
  if (type === "sync.backoff_scheduled") {
    return "warn";
  }
  if (type === "message.confirmed" || type === "sync.completed") {
    return "ok";
  }
  return "info";
}

function logTone(level: ClientDiagnosticLog["level"]): TimelineItem["tone"] {
  if (level === "error") {
    return "error";
  }
  if (level === "warn") {
    return "warn";
  }
  return "info";
}
