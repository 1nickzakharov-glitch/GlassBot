import { existsSync } from "node:fs";

// The source runs from src/daemon; the packaged entry runs from dist.
const fromBundle = new URL("../", import.meta.url);
export const projectRoot = existsSync(new URL("package.json", fromBundle))
  ? fromBundle
  : new URL("../../", import.meta.url);
