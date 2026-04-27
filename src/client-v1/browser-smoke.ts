import { ProfileServiceClient } from "./profile-client.js";
import { SessionClientLayer } from "./session-layer.js";

async function main(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app root element.");
  }

  const params = new URLSearchParams(window.location.search);
  const wsUrl = params.get("wsUrl") ?? "ws://127.0.0.1:8787/ws";
  const authToken = params.get("authToken") ?? "valid-test-token";

  const sessionLayer = new SessionClientLayer({
    url: wsUrl,
    authToken,
    clientKind: "browser"
  });
  const profileClient = new ProfileServiceClient(sessionLayer);

  const hooks: string[] = [];
  const unsubscribe = profileClient.onHook((hook) => {
    hooks.push(hook.hook);
  });

  try {
    const updated = await profileClient.setProfile("browser-profile", {
      displayName: "browser-user",
      bio: "from-browser"
    });
    const loaded = await profileClient.getProfile("browser-profile");

    if (updated.displayName !== "browser-user" || loaded.bio !== "from-browser") {
      throw new Error("Profile roundtrip did not match expected values.");
    }

    if (!hooks.includes("profile.updated")) {
      throw new Error("Expected profile.updated hook was not received.");
    }

    root.textContent = `PASS: ${loaded.id} / ${loaded.displayName} / ${loaded.bio}`;
    root.setAttribute("data-status", "pass");
  } catch (error) {
    root.textContent = `FAIL: ${error instanceof Error ? error.message : String(error)}`;
    root.setAttribute("data-status", "fail");
  } finally {
    unsubscribe();
    await sessionLayer.disconnect();
  }
}

void main();
