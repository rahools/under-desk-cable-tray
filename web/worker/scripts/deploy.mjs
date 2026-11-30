// Deploys with an image that CI already built, instead of building on this machine.
//
//   npm run deploy                         # uses :latest from the Cloudflare registry
//   npm run deploy -- <tag-or-full-ref>    # e.g. sha-b4e09738b2d9
//   npm run deploy -- <ref> --dry-run      # extra args go to `wrangler deploy`
//
// wrangler.jsonc keeps `image: ../container/Dockerfile` so `wrangler dev` still works. For
// deploys this writes wrangler.deploy.jsonc (gitignored) with the registry image swapped in.
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const strip = (text) => text.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
const config = JSON.parse(strip(readFileSync("wrangler.jsonc", "utf8")));

const [arg = "latest", ...rest] = process.argv.slice(2);
const registry = `registry.cloudflare.com/${config.account_id}`;
const image = arg.includes("/") ? arg : `${registry}/underdesk-tray-traygen:${arg}`;   // arg is a tag unless it is a full reference

for (const c of config.containers) {
  c.image = image;
  delete c.image_build_context;
}
writeFileSync("wrangler.deploy.jsonc", JSON.stringify(config, null, 2) + "\n");
console.log(`Deploying with image ${image}`);

const run = spawnSync("npx", ["wrangler", "deploy", "-c", "wrangler.deploy.jsonc", ...rest], { stdio: "inherit" });
process.exit(run.status ?? 1);
