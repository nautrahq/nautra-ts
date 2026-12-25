// SPDX-License-Identifier: Apache-2.0
// Builds dist/ from src/, with nothing of a shell so that it works on Windows too.
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
rmSync("dist", { recursive: true, force: true });
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], { stdio: "inherit" });
for (const name of ["nautra.mjs", "sealed.mjs", "shelf.mjs", "kernel.wasm"]) cpSync(`src/host/${name}`, `dist/host/${name}`);
