// SPDX-License-Identifier: Apache-2.0
// Runs the package in Chrome, served as it is: no bundler, no special headers.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

const root = new URL("../", import.meta.url);
const types = { html: "text/html", js: "text/javascript", mjs: "text/javascript", wasm: "application/wasm" };
let server, browser, page;
before(async () => {
  server = createServer(async (q, a) => {
    const path = new URL(q.url, "http://x").pathname;
    if (path === "/") return a.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>");
    try {
      const data = await readFile(new URL(`.${path}`, root));
      a.writeHead(200, { "content-type": types[path.split(".").pop()] ?? "application/octet-stream" }).end(data);
    } catch { a.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch({ channel: "chrome" });
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    globalThis.sdk = await import("/dist/browser.js");
    globalThis.image = { layers: [await (await fetch("/test/fixtures/probe.tar")).blob()] };
  });
});
after(async () => { await browser?.close(); server?.close(); });

test("runs a program", async () => {
  const r = await page.evaluate(async () => {
    const { text, exitCode } = await new sdk.NautraBox({ image, environment: { WHO: "chrome" } }).run(["/bin/probe", "hello"]);
    return { text, exitCode };
  });
  assert.deepEqual(r, { text: "hello from chrome\n", exitCode: 0 });
});

test("keeps its storage in memory", async () => {
  assert.equal(await page.evaluate(async () => {
    const box = new sdk.NautraBox({ image, storage: { store: sdk.memory(), guestPath: "/data" } });
    await box.run(["/bin/probe", "put", "x"]);
    return (await box.run(["/bin/probe", "get"])).text;
  }), "x\n");
});

test("needs a way to connect, and uses it for what is granted only", async () => {
  const r = await page.evaluate(async () => {
    const network = ["pong.example:7"];
    let code;
    try { new sdk.NautraBox({ image, network }); } catch (e) { code = e.code; }
    const asked = [];
    const connect = async (to) => {
      asked.push(`${to.host}:${to.port}`);
      let said;
      const heard = new Promise((r) => { said = r; });
      let n = 0;
      return { read: async () => (await heard, n++ ? null : new TextEncoder().encode("pong\n")), write: async () => said(), close() {} };
    };
    const box = new sdk.NautraBox({ image, network, connect });
    const { text } = await box.run(["/bin/probe", "dial", "pong.example:7"]);
    const { exitCode } = await box.run(["/bin/probe", "dial", "pong.example:8"]);
    return { code, text, exitCode, asked };
  });
  assert.deepEqual(r, { code: "no-network", text: "pong\n", exitCode: 1, asked: ["pong.example:7"] });
});

test("ends a program that never waits, with the page alive meanwhile", async () => {
  assert.equal(await page.evaluate(async () => {
    const p = new sdk.NautraBox({ image }).start(["/bin/probe", "spin"]);
    for await (const _ of p.output) break;
    p.terminate();
    return p.exitCode.catch((e) => e.code);
  }), "terminated");
});
