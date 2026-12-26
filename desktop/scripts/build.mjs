// Сборка программы. Адрес сайта и ключ подписи внедряются здесь и в репозиторий не попадают:
// EXAM_APP_ORIGIN, EXAM_APP_KEY (или файл desktop/.key), EXAM_APP_TEST=1 — сборка для проверок.
import { build } from "esbuild"; import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const test = process.env.EXAM_APP_TEST === "1";
// Проверочная сборка не берёт настоящий ключ из файла: только явно заданный.
const key = process.env.EXAM_APP_KEY || (!test && existsSync(join(root, ".key")) ? readFileSync(join(root, ".key"), "utf8").trim() : "");
if (!key && !test) { console.error("Нет ключа подписи: EXAM_APP_KEY или desktop/.key"); process.exit(1); }
const define = {
  __ORIGIN__: JSON.stringify(process.env.EXAM_APP_ORIGIN || "https://www.studyfreeforum.com"),
  __KEY__: JSON.stringify(key || "test-key"), __TEST__: JSON.stringify(test), __VERSION__: JSON.stringify(pkg.version),
};
rmSync(join(root, "dist"), { recursive: true, force: true }); mkdirSync(join(root, "dist"));
const common = { bundle: true, platform: "node", target: "node22", format: "cjs", minify: !test, define, logLevel: "warning" };
await build({ ...common, entryPoints: [join(root, "src/main.ts")], outfile: join(root, "dist/main.js"), external: ["electron", "koffi"] });
await build({ ...common, entryPoints: [join(root, "src/preload.ts")], outfile: join(root, "dist/preload.js"), external: ["electron"] });
copyFileSync(join(root, "src/offline.html"), join(root, "dist/offline.html"));
console.log(`собрано ${pkg.version}${test ? " (проверочная)" : ""}`);
