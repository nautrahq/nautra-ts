// SPDX-License-Identifier: Apache-2.0
// The least that has to work in every runtime that is not Node.js: deno run -A test/smoke.mjs, bun test/smoke.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NautraBox, directory, file } from "../dist/node.js";

const server = createServer((c) => { c.on("error", () => {}); c.once("data", () => c.end("pong\n")); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address(), kept = await mkdtemp(join(tmpdir(), "nautra-"));
const box = new NautraBox({
  image: { layers: [file(fileURLToPath(new URL("fixtures/probe.tar", import.meta.url)))] },
  environment: { WHO: "nautra" },
  network: [{ host: "pong.example", port, address: "127.0.0.1" }],
  storage: { store: directory(kept), guestPath: "/data" },
});
const run = async (...a) => (await box.run(["/bin/probe", ...a], { signal: AbortSignal.timeout(20_000) })).text;
assert.equal(await run("hello"), "hello from nautra\n");
for (let k = 0; k < 10; k++) assert.equal(await run("dial", `pong.example:${port}`), "pong\n");
await run("put", "x");
assert.equal(await run("get"), "x\n");
const spinning = box.start(["/bin/probe", "spin"]);
for await (const _ of spinning.output) break;
spinning.terminate();
await assert.rejects(spinning.exitCode, { code: "terminated" });
server.close();
await rm(kept, { recursive: true });
console.log("ok");
