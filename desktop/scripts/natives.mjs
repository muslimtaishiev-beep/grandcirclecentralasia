// koffi для всех платформ, под которые собираем: npm ставит только для текущей.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."); const v = JSON.parse(readFileSync(join(root, "node_modules/koffi/package.json"), "utf8")).version;
for (const t of ["darwin-arm64", "darwin-x64", "win32-x64"]) {
  const dir = join(root, "node_modules/@koromix", `koffi-${t}`); if (existsSync(join(dir, "package.json"))) continue;
  const tmp = mkdtempSync(join(tmpdir(), "koffi-"));
  execFileSync("npm", ["pack", `@koromix/koffi-${t}@${v}`, "--pack-destination", tmp, "--silent"], { shell: process.platform === "win32", stdio: "inherit" });
  mkdirSync(dir, { recursive: true }); execFileSync("tar", ["-xzf", join(tmp, readdirSync(tmp)[0]), "-C", dir, "--strip-components=1"]); rmSync(tmp, { recursive: true, force: true });
}
console.log("koffi:", readdirSync(join(root, "node_modules/@koromix")).join(", "));
