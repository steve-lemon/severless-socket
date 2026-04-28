import { ProfileServiceClient, SessionClientLayer } from "serverless-socket";
import { createNodeWebSocketFactory } from "serverless-socket/node";

const session = new SessionClientLayer({
  url: "ws://127.0.0.1:8787/ws",
  authToken: "valid-test-token",
  clientKind: "node",
  webSocketFactory: createNodeWebSocketFactory(),
  detailedLogging: true,
  logger: (entry) => {
    console.debug("[socket log]", entry.level, entry.event, entry.details ?? {});
  }
});

const profiles = new ProfileServiceClient(session);

const profile = await profiles.setProfile("profile-node", {
  displayName: "Node profile"
});

console.log(profile);
await session.disconnect();
