// Build and pack a source snapshot so concurrent builds cannot mutate its dist/.
import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const stage = mkdtempSync(join(tmpdir(), "parcel-pack-"));
const destination = resolve(process.argv[2] ?? root);
try {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const missing = files.filter(file => {
    try { lstatSync(join(root, file)); return false; }
    catch (error) { if (error.code === "ENOENT") return true; throw error; }
  });
  if (missing.length) throw new Error(`Tracked files are missing from the working tree: ${missing.join(", ")}. Commit or restore these deletions before packaging.`);
  for (const file of files) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    const source = join(root, file);
    if (lstatSync(source).isSymbolicLink()) {
      symlinkSync(readlinkSync(source), join(stage, file));
    } else {
      cpSync(source, join(stage, file));
    }
  }
  symlinkSync(join(root, "node_modules"), join(stage, "node_modules"), "dir");
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(stage, "tsconfig.json")], {
    cwd: root, stdio: "inherit",
  });
  const result = execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", destination], { cwd: stage, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  // npm 11 returns an array; npm 12 keys the same records by package name.
  const [{ filename }] = Object.values(JSON.parse(result));
  console.log(`Packed isolated source snapshot: ${filename}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
