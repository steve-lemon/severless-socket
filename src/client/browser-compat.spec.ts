import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

test("browser client modules bundle without node-only dependencies", async () => {
  const result = await build({
    entryPoints: ["src/client/browser-smoke.ts"],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent"
  });

  assert.ok(result.outputFiles.length > 0);
  const code = result.outputFiles[0]?.text ?? "";
  assert.ok(!code.includes('from "ws"'));
  assert.ok(!code.includes('from "node:crypto"'));
});

test("package root entry bundles for browsers without node-only dependencies", async () => {
  const result = await build({
    entryPoints: ["dist/index.js"],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    logLevel: "silent"
  });

  assert.ok(result.outputFiles.length > 0);
  const code = result.outputFiles[0]?.text ?? "";
  assert.ok(!code.includes('from "ws"'));
  assert.ok(!code.includes("node:"));
});
