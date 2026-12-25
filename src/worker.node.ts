// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { parentPort } from "node:worker_threads";
import { serve } from "./worker.js";

const port = parentPort!;
port.on("message", serve((m) => port.postMessage(m), async () =>
  URL.createObjectURL(new Blob([await readFile(new URL("./host/kernel.wasm", import.meta.url))], { type: "application/wasm" }))));
