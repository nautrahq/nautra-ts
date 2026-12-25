// SPDX-License-Identifier: Apache-2.0
import type { FromWorker, ToWorker } from "./protocol.js";
import { serve } from "./worker.js";

const post = (m: FromWorker) => (self as unknown as { postMessage(m: FromWorker): void }).postMessage(m);
const hear = serve(post, async () => new URL("./host/kernel.wasm", import.meta.url).href);
addEventListener("message", (e: MessageEvent<ToWorker>) => hear(e.data));
