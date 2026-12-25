// SPDX-License-Identifier: Apache-2.0
// Node.js, Deno and Bun.
import { Worker } from "node:worker_threads";
import { Box, type BoxOptions, type Platform } from "./box.js";
import { connect } from "./node/connect.js";
export * from "./api.js";
export { directory, file } from "./node/files.js";

const platform: Platform = {
  connect,
  spawn(heard, failed) {
    const worker = new Worker(new URL("./worker.node.js", import.meta.url), { execArgv: [] });
    worker.on("message", heard);
    worker.on("error", (e) => failed(String(e)));
    worker.on("exit", () => failed("the worker ended"));
    return { post: (m) => worker.postMessage(m), terminate: () => void worker.terminate() };
  },
};

export class NautraBox extends Box {
  constructor(options: BoxOptions) { super(options, platform); }
}
