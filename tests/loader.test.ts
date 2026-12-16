import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FiberState } from "cordis";
import { startKernel, stopKernel } from "../src/kernel.ts";
import { isActive, loaderPlugin, mountPlugin, resolvePluginPath } from "../src/loader.ts";
import { runtimePluginsDir } from "../src/config.ts";
import { webPlugin } from "../src/plugins/web/index.ts";

test("runtime plugin paths resolve under plugins/runtime", () => {
  const p = resolvePluginPath("welcome.ts", "/app");
  assert.equal(p, "/app/" + runtimePluginsDir + "/welcome.ts");
  assert.equal(resolvePluginPath("/abs/x.ts", "/app"), "/abs/x.ts");
});

const draw = fileURLToPath(new URL("./fixtures/draw.ts", import.meta.url));
const broken = fileURLToPath(new URL("./fixtures/broken.ts", import.meta.url));

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        reject(new Error("no port"));
        return;
      }
      const port = addr.port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

test("mounting a plugin draws on the canvas without restart", async () => {
  const port = await freePort();
  const ctx = await startKernel([
    [webPlugin, { port, host: "127.0.0.1" }],
    loaderPlugin,
  ]);
  try {
    const before = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.doesNotMatch(before, /hello-canvas/);
    const { fiber } = await mountPlugin(ctx, draw);
    assert.equal(isActive(fiber), true);
    const after = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(after, /hello-canvas/);
    const port2 = port;
    const viaHttp = await fetch(`http://127.0.0.1:${port2}/load`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file: draw }),
    });
    assert.equal(viaHttp.status, 200);
    const listed = await (await fetch(`http://127.0.0.1:${port2}/plugins`)).json() as Array<{ name: string }>;
    assert.ok(listed.some((p) => p.name === "draw"));
    const unloaded = await fetch(`http://127.0.0.1:${port2}/unload`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "draw" }),
    });
    assert.equal(unloaded.status, 200);
  } finally {
    await stopKernel(ctx);
  }
});

test("broken plugin does not become ACTIVE and does not replace canvas", async () => {
  const port = await freePort();
  const ctx = await startKernel([[webPlugin, { port, host: "127.0.0.1" }]]);
  try {
    await mountPlugin(ctx, draw);
    let failed = false;
    try {
      await mountPlugin(ctx, broken);
    } catch {
      failed = true;
    }
    const fibers = [...ctx.registry.values()].flatMap((rt) => [...rt.fibers]);
    const brokenFiber = fibers.find((f) => f.name === "broken");
    if (brokenFiber) {
      assert.notEqual(brokenFiber.state, FiberState.ACTIVE);
    } else {
      assert.equal(failed, true);
    }
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /hello-canvas/);
  } finally {
    await stopKernel(ctx);
  }
});
