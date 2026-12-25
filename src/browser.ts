// SPDX-License-Identifier: Apache-2.0
import { Box, type BoxOptions, type Platform } from "./box.js";
import type { FromWorker } from "./protocol.js";
export * from "./api.js";

const platform: Platform = {
  spawn(heard, failed) {
    // Written so that a bundler finds the worker.
    const worker = new Worker(new URL("./worker.browser.js", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<FromWorker>) => heard(e.data);
    worker.onerror = (e) => failed(e.message || "the worker could not be loaded");
    return { post: (m) => worker.postMessage(m), terminate: () => worker.terminate() };
  },
};

export class NautraBox extends Box {
  constructor(options: BoxOptions) { super(options, platform); }
}
