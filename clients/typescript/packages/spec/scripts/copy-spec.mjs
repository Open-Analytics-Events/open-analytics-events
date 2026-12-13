import { cpSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoSpec = join(pkgRoot, "../../../..", "spec");
const distSpec = join(pkgRoot, "dist", "spec");

rmSync(distSpec, { recursive: true, force: true });
mkdirSync(distSpec, { recursive: true });
// Hidden files are local ones, such as .DS_Store.
const filter = (source) => !basename(source).startsWith(".");
for (const dir of ["schemas", "tck"]) {
  cpSync(join(repoSpec, dir), join(distSpec, dir), { recursive: true, filter });
}
