#!/usr/bin/env node
import { main } from "./main.js";
import { c, err } from "./ui.js";

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    err(c.red(`tacitly: ${(e as Error).stack ?? String(e)}`));
    process.exitCode = 1;
  },
);
