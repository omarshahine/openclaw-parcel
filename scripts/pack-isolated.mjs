// Build and pack a source snapshot so concurrent builds cannot mutate its dist/.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const stage = mkdtempSync(join(tmpdir(), "parcel-pack-"));
const destination = resolve(process.argv[2] ?? root);
try {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const file of files) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    cpSync(join(root, file), join(stage, file));
  }
  symlinkSync(join(root, "node_modules"), join(stage, "node_modules"), "dir");
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(stage, "tsconfig.json")], {
    cwd: root, stdio: "inherit",
  });
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", destination], { cwd: stage, stdio: "inherit" });
  const { name, version } = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
  console.log(`Packed isolated source snapshot: ${name}-${version}.tgz`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
