import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, "site-dist");
const kit = resolve(root, "node_modules/fragment-kit");
const kitFiles = [
  ...["bytes", "callbacks", "cid", "compression", "envelope", "named-link", "runtime-context", "storage", "url-state"]
    .map(name => `src/core/${name}.js`),
  "src/drafts/local-drafts.js",
  "vendor/lz-string-1.5.0.mjs",
  "vendor/LICENSE-lz-string",
  "LICENSE",
];

await rm(output, { recursive: true, force: true });
await cp(resolve(root, "site"), output, { recursive: true });
await cp(resolve(root, "dist"), resolve(output, "lib"), {
  recursive: true,
  filter: path => !path.endsWith(".d.ts"),
});
await Promise.all(kitFiles.map(async file => {
  const destination = resolve(output, "fragment-kit", file);
  await mkdir(dirname(destination), { recursive: true });
  await cp(resolve(kit, file), destination);
}));
