// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AddressRefused, NautraBox, NautraError, directory, file, memory } from "@nautra/sdk";
import { connect, isPublic } from "../dist/node/connect.js";

const image = { layers: [file(new URL("fixtures/probe.tar", import.meta.url))] };
const code = (c) => (e) => e instanceof NautraError && e.code === c;
const temporary = async (t) => {
  const d = await mkdtemp(join(tmpdir(), "nautra-"));
  t.after(() => rm(d, { recursive: true, force: true }));
  return d;
};
/** A server on this machine that answers with "pong". */
const answerer = async (t) => {
  const s = createServer((c) => { c.on("error", () => {}); c.once("data", () => c.end("pong\n")); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => s.close());
  return s.address().port;
};

test("runs a program with its environment", async () => {
  const r = await new NautraBox({ image, environment: { WHO: "nautra" } }).run(["/bin/probe", "hello"]);
  assert.equal(r.text, "hello from nautra\n");
  assert.equal(r.exitCode, 0);
});

test("takes a layer from memory", async () => {
  const layer = new Uint8Array(await readFile(new URL("fixtures/probe.tar", import.meta.url)));
  for (const l of [layer, new Blob([layer])]) assert.equal((await new NautraBox({ image: { layers: [l] } }).run(["/bin/probe", "exit", "0"])).exitCode, 0);
});

test("gives the exit code and standard error", async () => {
  const r = await new NautraBox({ image }).run(["/bin/probe", "exit", "7"]);
  assert.equal(r.exitCode, 7);
  assert.equal(r.stdout.length, 0);
  assert.equal(new TextDecoder().decode(r.stderr), "leaving\n");
});

test("talks while it runs", async () => {
  const p = new NautraBox({ image }).start(["/bin/probe", "upper"]);
  const output = p.output[Symbol.asyncIterator]();
  const next = async () => { const { done, value } = await output.next(); return done ? null : new TextDecoder().decode(value.data); };
  p.write("one\n"); // before the program is up
  assert.equal(await next(), "ONE\n");
  p.write("two\n");
  assert.equal(await next(), "TWO\n");
  p.closeInput();
  assert.equal(await p.exitCode, 0);
  assert.equal(await next(), null);
});

test("takes a large input whole", async () => {
  const r = await new NautraBox({ image }).run(["/bin/probe", "count"], { input: new Uint8Array(3_000_001).fill(65) });
  assert.equal(r.text, "3000001\n");
});

test("keeps its storage and leaves out what is excluded", async (t) => {
  const d = await temporary(t);
  const box = new NautraBox({ image, storage: { store: directory(d), guestPath: "/data", excluding: ["passing"] } });
  assert.equal((await box.run(["/bin/probe", "put", "still here"])).exitCode, 0);
  assert.equal(await readFile(join(d, "sub/kept"), "utf8"), "still here");
  assert.deepEqual((await readdir(d, { recursive: true })).sort(), ["sub", join("sub", "kept")]);
  assert.equal((await box.run(["/bin/probe", "get"])).text, "still here\n");
});

test("keeps its storage in memory", async () => {
  const box = new NautraBox({ image, storage: { store: memory(), guestPath: "/data" } });
  assert.equal((await box.run(["/bin/probe", "put", "x"])).exitCode, 0);
  assert.equal((await box.run(["/bin/probe", "get"])).text, "x\n");
});

test("without storage nothing is kept", async () => {
  const box = new NautraBox({ image });
  assert.equal((await box.run(["/bin/probe", "put", "x"])).exitCode, 0);
  assert.equal((await box.run(["/bin/probe", "get"])).exitCode, 1);
});

test("storage never leaves its directory", async (t) => {
  const d = await temporary(t), outside = await temporary(t);
  const store = directory(d), x = new Uint8Array(1);
  await symlink(outside, join(d, "sub"));
  for (const path of ["../out", "a/../../out", "/out", "sub/out"]) await assert.rejects(store.write(path, x));
  await assert.rejects(store.remove("sub/out"));
  // a file that was being written when its application ended is no file of the box
  await writeFile(join(d, `.nautra-${randomUUID()}`), "half");
  await writeFile(join(d, ".nautra-mine"), "whole");
  assert.deepEqual([...(await store.load()).keys()], [".nautra-mine"]);
  assert.deepEqual((await readdir(d)).sort(), [".nautra-mine", "sub"]);
  assert.deepEqual(await readdir(outside), []);
  // and the program's owner is told that what it wrote was not kept
  const box = new NautraBox({ image, storage: { store, guestPath: "/data" } });
  await assert.rejects(box.run(["/bin/probe", "put", "x"]), code("storage"));
  assert.deepEqual(await readdir(outside), []);
});

test("reaches only what it is granted", async (t) => {
  const port = await answerer(t);
  const refused = [];
  const onRefusal = (r) => refused.push(r);
  const box = new NautraBox({ image, network: [{ host: "pong.example", port, address: "127.0.0.1" }] });
  assert.equal((await box.run(["/bin/probe", "dial", `pong.example:${port}`], { onRefusal })).text, "pong\n");
  assert.deepEqual(refused, []);
  // the right host at another port
  const other = port === 9 ? 10 : 9;
  assert.equal((await box.run(["/bin/probe", "dial", `pong.example:${other}`], { onRefusal })).exitCode, 1);
  assert.deepEqual(refused.splice(0), [{ kind: "port", host: "pong.example", port: other }]);
  // this machine, by its address
  assert.equal((await box.run(["/bin/probe", "dial", `127.0.0.1:${port}`], { onRefusal })).exitCode, 1);
  // no network at all
  assert.equal((await new NautraBox({ image }).run(["/bin/probe", "dial", "example.com:443"], { onRefusal })).exitCode, 1);
  assert.ok(refused.some((r) => r.kind === "name" && r.host.startsWith("example.com")), JSON.stringify(refused));
});

test("hears every answer, whenever it comes", async (t) => {
  const port = await answerer(t);
  const box = new NautraBox({ image, network: [{ host: "pong.example", port, address: "127.0.0.1" }] });
  // An answer that came while the kernel was suspended elsewhere was lost in one run out of a few.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let k = 0; k < 10; k++) assert.equal((await box.run(["/bin/probe", "dial", `pong.example:${port}`], { signal: AbortSignal.timeout(8000) })).text, "pong\n");
  }));
});

test("a granted name does not lead to this machine", async (t) => {
  const port = await answerer(t);
  await assert.rejects(connect({ host: "localhost", port }), AddressRefused);
  (await connect({ host: "localhost", port, address: "127.0.0.1" })).close(); // unless the address is written out
  // In the box localhost is the box, and not every system resolves another name to itself: this one is said to.
  const refused = [];
  const box = new NautraBox({ image, network: [`inward.example:${port}`], connect: (to) => connect({ ...to, host: "localhost" }) });
  assert.equal((await box.run(["/bin/probe", "dial", `inward.example:${port}`], { onRefusal: (x) => refused.push(x) })).exitCode, 1);
  assert.deepEqual(refused, [{ kind: "address", host: "inward.example", port, address: refused[0].address }]);
  assert.ok(["127.0.0.1", "::1"].includes(refused[0].address));
});

test("knows which addresses are public", () => {
  for (const a of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111"]) assert.ok(isPublic(a), a);
  for (const a of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "255.255.255.255", "::1", "::", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1", "fd00:ec2::254", "64:ff9b::7f00:1", "2002:7f00:1::", "x"]) assert.ok(!isPublic(a), a);
});

test("can be ended, and runs several at once", async () => {
  const box = new NautraBox({ image, environment: { WHO: "x" } });
  const waiting = box.start(["/bin/probe", "wait"]), spinning = box.start(["/bin/probe", "spin"]);
  const [a, b] = await Promise.all([box.run(["/bin/probe", "hello"]), box.run(["/bin/probe", "exit", "3"])]);
  assert.deepEqual([a.exitCode, b.exitCode], [0, 3]);
  assert.ok(waiting.isRunning);
  for (const p of [waiting, spinning]) { p.terminate(); await assert.rejects(p.exitCode, code("terminated")); }
});

test("ends with its signal", async () => {
  await assert.rejects(new NautraBox({ image }).run(["/bin/probe", "wait"], { signal: AbortSignal.timeout(300) }), { name: "TimeoutError" });
});

test("says what is wrong", async () => {
  const box = new NautraBox({ image });
  assert.throws(() => box.start([]), code("invalid"));
  for (const g of ["example.com", "example.com:0", "example.com:1e3", "*:443", ":443", "https://example.com:443"]) assert.throws(() => new NautraBox({ image, network: [g] }), code("invalid"), g);
  assert.equal((await box.run(["/bin/none"])).exitCode, 127);
  await assert.rejects(new NautraBox({ image: { layers: [file("/nowhere.tar")] } }).run(["/x"]), code("unreadable-layer"));
  await assert.rejects(new NautraBox({ image: { layers: [new Uint8Array([0x1f, 0x8b, 8])] } }).run(["/x"]), code("unreadable-layer"));
});
