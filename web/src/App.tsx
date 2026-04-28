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

import {
  SessionClientLayer,
  type ClientDiagnosticLog,
  type SessionMetric,
  type SessionMonitorEvent
} from "serverless-socket/client-v1";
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
  appendDemoTrafficPoint,
  buildDemoTrafficPolyline,
  createDemoHeartbeatView,
  createDemoTrafficPoint,
  isDemoHeartbeatEvent,
  latestFirstChatItems,
  summarizeDemoTraffic,
  type DemoHeartbeatView,
  type DemoTone,
  type DemoTrafficPoint,
  type DemoTrafficPointInput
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
  tone: DemoTone;
}

interface RuntimeRef {
  session: SessionClientLayer;
  sync: ChatSyncClientV2;
  disposers: Array<() => void>;
}

const DEFAULT_WS_URL = "ws://127.0.0.1:8787/ws";
const DEFAULT_ROOM_ID = "demo-room";
const TRAFFIC_SAMPLE_INTERVAL_MS = 250;
const TRAFFIC_MIN_WINDOW_MS = 10_000;
const TRAFFIC_MAX_WINDOW_MS = 3 * 60_000;
const DEFAULT_TRAFFIC_WINDOW_MS = 15_000;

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
  const [trafficWindowMs, setTrafficWindowMs] = useState(DEFAULT_TRAFFIC_WINDOW_MS);
  const [detailedLogging, setDetailedLogging] = useState(false);
  const authorLabelMap = createAuthorLabelMap(clients);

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
        <label className="sliderControl">
          Timeline window
          <input
            type="range"
            min={TRAFFIC_MIN_WINDOW_MS / 1_000}
            max={TRAFFIC_MAX_WINDOW_MS / 1_000}
            step="5"
            value={trafficWindowMs / 1_000}
            onChange={(event) => setTrafficWindowMs(Number(event.target.value) * 1_000)}
          />
          <span className="rangeValue">{formatDuration(trafficWindowMs)}</span>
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
            trafficWindowMs={trafficWindowMs}
            authorLabelMap={authorLabelMap}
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
  trafficWindowMs,
  authorLabelMap,
  detailedLogging
}: {
  config: DemoClientConfig;
  enabled: boolean;
  runKey: number;
  wsUrl: string;
  roomId: string;
  syncBatchSize: number;
  maxConcurrentSyncs: number;
  trafficWindowMs: number;
  authorLabelMap: Record<string, string>;
  detailedLogging: boolean;
}): ReactElement {
  const runtimeRef = useRef<RuntimeRef | undefined>(undefined);
  const activeRef = useRef(true);
  const latestMonitorRef = useRef<ChatSyncMonitorSnapshot | undefined>(undefined);
  const latestTrafficStateRef = useRef<DemoTrafficPointInput>({
    label: "waiting",
    tone: "info"
  });
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState<ClientStatus>("idle");
  const [error, setError] = useState<string>();
  const [sessionLabel, setSessionLabel] = useState("no-session");
  const [room, setRoom] = useState<ChatRoomSnapshot>();
  const [monitor, setMonitor] = useState<ChatSyncMonitorSnapshot>();
  const [draft, setDraft] = useState(() => `hello from ${config.label}`);
  const [sending, setSending] = useState(false);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [trafficPoints, setTrafficPoints] = useState<DemoTrafficPoint[]>([]);
  const [heartbeat, setHeartbeat] = useState<DemoHeartbeatView>(() => createDemoHeartbeatView());
  const deferredTimeline = useDeferredValue(timeline);
  const deferredTrafficPoints = useDeferredValue(trafficPoints);
  const trafficPointLimit = Math.ceil(trafficWindowMs / TRAFFIC_SAMPLE_INTERVAL_MS);

  useEffect(() => {
    activeRef.current = active;
    runtimeRef.current?.sync.setRoomActivity(roomId, active);
  }, [active, roomId]);

  useEffect(() => {
    setTrafficPoints((current) => current.slice(-Math.max(1, trafficPointLimit)));
  }, [trafficPointLimit]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const timer = window.setInterval(() => {
      const latest = latestTrafficStateRef.current;
      appendTrafficPoint(setTrafficPoints, latestMonitorRef.current, {
        ...latest,
        at: nowMs()
      }, trafficPointLimit);
      latestTrafficStateRef.current = {
        ...latestTrafficStateRef.current,
        label: latest.label === "waiting" ? latest.label : "flow",
        tone: latest.label === "waiting" ? latest.tone : "info",
        heartbeatCount: 0,
        eventCount: 0,
        latencyMs: (latest.latencyMs ?? 0) > 0 ? (latest.latencyMs ?? 0) * 0.82 : 0
      };
    }, TRAFFIC_SAMPLE_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [enabled, runKey, trafficPointLimit]);

  useEffect(() => {
    if (!enabled) {
      disposeRuntime(runtimeRef.current);
      runtimeRef.current = undefined;
      setStatus("idle");
      setHeartbeat(createDemoHeartbeatView("stopped"));
      pushTrafficState(latestTrafficStateRef, {
        label: "stopped",
        tone: "warn",
        eventCount: 1
      });
      appendTrafficPoint(setTrafficPoints, latestMonitorRef.current, latestTrafficStateRef.current, trafficPointLimit);
      appendTimeline(setTimeline, "stopped", "사용자 요청으로 연결을 정리했습니다.", "warn");
      return;
    }

    let disposed = false;
    setError(undefined);
    setRoom(undefined);
    setMonitor(undefined);
    setTrafficPoints([]);
    latestMonitorRef.current = undefined;
    latestTrafficStateRef.current = {
      label: "waiting",
      tone: "info"
    };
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
          pushTrafficState(latestTrafficStateRef, {
            at: event.at,
            label: event.type,
            tone: eventTone(event.type),
            heartbeatCount: 1,
            eventCount: event.type === "heartbeat.timeout" ? 1 : 0
          });
          if (event.type !== "heartbeat.timeout") {
            return;
          }
        }
        pushTrafficState(latestTrafficStateRef, eventToTrafficInput(event));
        appendTimeline(setTimeline, event.type, describeSessionEvent(event), eventTone(event.type));
      },
      onMetric: (metric) => {
        pushTrafficState(latestTrafficStateRef, metricToTrafficInput(metric));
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
        latestMonitorRef.current = update.snapshot;
        pushTrafficState(latestTrafficStateRef, {
          at: update.at,
          label: update.reason,
          tone: update.metric ? "ok" : "info",
          queueDepth: update.snapshot.queueDepth,
          activeSyncs: update.snapshot.activeSyncs,
          pendingOutboundMessages: update.snapshot.pendingOutboundMessages,
          roomsNeedingSync: update.snapshot.roomsNeedingSync,
          eventCount: update.event ? 1 : 0
        });
        startTransition(() => {
          setMonitor(update.snapshot);
        });
      },
      onSyncEvent: (event) => {
        pushTrafficState(latestTrafficStateRef, {
          at: event.at,
          label: event.type,
          tone: syncEventTone(event.type),
          eventCount: 1
        });
        appendTimeline(setTimeline, event.type, describeSyncEvent(event), syncEventTone(event.type));
      },
      onSyncMetric: (metric) => {
        pushTrafficState(latestTrafficStateRef, syncMetricToTrafficInput(metric));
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

      <TrafficTimeline points={deferredTrafficPoints} />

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
            <div className="messageBody">
              <p>{item.text}</p>
              <small>{formatAuthorName(item.authorId, authorLabelMap)}</small>
            </div>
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

function TrafficTimeline({ points }: { points: DemoTrafficPoint[] }): ReactElement {
  const summary = summarizeDemoTraffic(points);
  const queuePath = buildDemoTrafficPolyline(points, "queueDepth");
  const syncPath = buildDemoTrafficPolyline(points, "activeSyncs");
  const pendingPath = buildDemoTrafficPolyline(points, "pendingOutboundMessages");
  const needsPath = buildDemoTrafficPolyline(points, "roomsNeedingSync");
  const latencyPath = buildDemoTrafficPolyline(points, "latencyMs");

  return (
    <section className="trafficPanel" aria-label="client traffic timeline">
      <header>
        <div>
          <strong>traffic timeline</strong>
          <span>{formatDuration(summary.windowMs)} window</span>
        </div>
        <small>{summary.latest ? `${summary.latest.label} · ${formatClock(summary.latest.at)}` : "waiting"}</small>
      </header>
      <svg className="trafficChart" viewBox="0 0 320 96" role="img" aria-label="monitoring traffic chart">
        <line className="trafficGrid" x1="10" x2="310" y1="18" y2="18" />
        <line className="trafficGrid" x1="10" x2="310" y1="48" y2="48" />
        <line className="trafficGrid" x1="10" x2="310" y1="78" y2="78" />
        {points.length === 0 ? (
          <text className="trafficEmpty" x="160" y="52" textAnchor="middle">
            collecting metrics
          </text>
        ) : null}
        <polyline className="trafficLine queue" points={queuePath} />
        <polyline className="trafficLine sync" points={syncPath} />
        <polyline className="trafficLine pending" points={pendingPath} />
        <polyline className="trafficLine needs" points={needsPath} />
        <polyline className="trafficLine latency" points={latencyPath} />
        {points.map((point, index) => (
          <circle
            className={`trafficDot ${point.tone}`}
            cx={trafficMarkerX(points, point)}
            cy={point.heartbeatCount > 0 ? 86 : 82}
            r={point.eventCount > 0 || point.heartbeatCount > 0 ? 2.2 : 0}
            key={`${point.at}:${point.label}:${index}`}
          />
        ))}
      </svg>
      <div className="trafficLegend">
        <span className="queue">queue {summary.maxQueueDepth}</span>
        <span className="sync">sync {summary.maxActiveSyncs}</span>
        <span className="pending">pending {summary.maxPendingOutboundMessages}</span>
        <span className="needs">needs {summary.maxRoomsNeedingSync}</span>
        <span className="latency">latency {Math.round(summary.maxLatencyMs)}ms</span>
      </div>
    </section>
  );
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

function appendTrafficPoint(
  setTrafficPoints: Dispatch<SetStateAction<DemoTrafficPoint[]>>,
  monitor: ChatSyncMonitorSnapshot | undefined,
  input: DemoTrafficPointInput,
  limit: number
): void {
  setTrafficPoints((current) =>
    appendDemoTrafficPoint(
      current,
      createDemoTrafficPoint({
        ...monitorToTrafficInput(monitor),
        ...input
      }),
      limit
    )
  );
}

function pushTrafficState(
  latestTrafficStateRef: { current: DemoTrafficPointInput },
  input: DemoTrafficPointInput
): void {
  latestTrafficStateRef.current = mergeTrafficInput(latestTrafficStateRef.current, input);
}

function monitorToTrafficInput(monitor: ChatSyncMonitorSnapshot | undefined): Partial<DemoTrafficPointInput> {
  return {
    queueDepth: monitor?.queueDepth ?? 0,
    activeSyncs: monitor?.activeSyncs ?? 0,
    pendingOutboundMessages: monitor?.pendingOutboundMessages ?? 0,
    roomsNeedingSync: monitor?.roomsNeedingSync ?? 0
  };
}

function mergeTrafficInput(base: DemoTrafficPointInput, incoming: DemoTrafficPointInput): DemoTrafficPointInput {
  return {
    ...base,
    ...incoming,
    heartbeatCount: (base.heartbeatCount ?? 0) + (incoming.heartbeatCount ?? 0),
    eventCount: (base.eventCount ?? 0) + (incoming.eventCount ?? 0),
    latencyMs: Math.max(base.latencyMs ?? 0, incoming.latencyMs ?? 0)
  };
}

function eventToTrafficInput(event: SessionMonitorEvent): DemoTrafficPointInput {
  return {
    at: event.at,
    label: event.type,
    tone: eventTone(event.type),
    eventCount: 1
  };
}

function metricToTrafficInput(metric: SessionMetric): DemoTrafficPointInput {
  return {
    at: metric.at,
    label: metric.name,
    tone: metric.value > 0 ? "ok" : "info",
    latencyMs: metric.name.endsWith("_ms") ? metric.value : 0,
    eventCount: metric.name === "request.retry_count" || metric.name === "heartbeat.timeout_count" ? metric.value : 0
  };
}

function syncMetricToTrafficInput(metric: ChatSyncMetric): DemoTrafficPointInput {
  return {
    at: metric.at,
    label: metric.name,
    tone: metric.name.includes("loop") ? "ok" : "info",
    queueDepth: metric.name === "scheduler.queue_depth" ? metric.value : undefined,
    activeSyncs: metric.name === "scheduler.active_syncs" ? metric.value : undefined,
    latencyMs: metric.name.startsWith("message.loop") ? metric.value : 0
  };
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

function createAuthorLabelMap(clients: DemoClientConfig[]): Record<string, string> {
  return Object.fromEntries(
    clients.map((client) => [`user:${client.token}`, client.label])
  );
}

function formatAuthorName(authorId: string, authorLabelMap: Record<string, string>): string {
  const mapped = authorLabelMap[authorId];
  if (mapped) {
    return mapped;
  }

  if (authorId.startsWith("user:")) {
    return authorId.slice("user:".length);
  }

  return authorId;
}

function formatClock(value: number): string {
  return new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(value);
}

function formatDuration(value: number): string {
  if (value < 1_000) {
    return `${Math.round(value)}ms`;
  }

  return `${Math.round(value / 1_000)}s`;
}

function trafficMarkerX(points: DemoTrafficPoint[], point: DemoTrafficPoint): number {
  const firstAt = points[0]?.at ?? point.at;
  const lastAt = points.at(-1)?.at ?? firstAt;
  const windowMs = Math.max(1, lastAt - firstAt);
  return 10 + ((point.at - firstAt) / windowMs) * 300;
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
