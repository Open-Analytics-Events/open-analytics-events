#!/usr/bin/env node
import { parseArgs } from "node:util";
import { startTestEndpoint } from "./index.ts";

const { values } = parseArgs({ options: { port: { type: "string", default: "4319" } } });
const endpoint = await startTestEndpoint({
  port: Number(values.port),
  onAccept: (message) => console.log(JSON.stringify(message)),
});
console.log(endpoint.url);
const stop = () => {
  void endpoint.close();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
