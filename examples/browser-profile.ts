import { ProfileServiceClient, SessionClientLayer } from "serverless-socket";

const session = new SessionClientLayer({
  url: "wss://example.com/ws",
  authToken: "issued-token",
  clientKind: "browser",
  onMetric: (metric) => {
    console.debug("[socket metric]", metric.name, metric.value);
  }
});

const profiles = new ProfileServiceClient(session);

profiles.onHook((hook) => {
  console.debug("[profile hook]", hook.key, hook.data.displayName);
});

const profile = await profiles.getProfile("profile-1");
console.log(profile.displayName);

await profiles.setProfile("profile-1", {
  displayName: "Updated name"
});

await session.disconnect();
