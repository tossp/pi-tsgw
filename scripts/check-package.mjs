import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// npm 不同版本分别按数组或包名返回打包结果。
const [manifest] = Object.values(JSON.parse(readFileSync(0, "utf8")));
const packed = new Set(manifest.files.map(file => file.path));
const tracked = execFileSync("git", [
  "ls-files", "-z", "--", "package.json", "README.md", "LICENSE", "index.ts",
  "extensions/*.ts", "prompts/*.ts", "skills/",
], { encoding: "utf8" });
const expected = new Set(tracked.split("\0").filter(path =>
  path && !/\.test(-support)?\.ts$/.test(path) && !path.endsWith("/AGENTS.md"),
));

for (const path of expected.difference(packed)) {
  console.error(`发布包缺少文件 ${path}`);
  process.exitCode = 1;
}
for (const path of packed.difference(expected)) {
  console.error(`发布包包含非预期文件 ${path}`);
  process.exitCode = 1;
}
if (!process.exitCode) console.log(`发布包清单检查通过，共 ${packed.size} 个文件。`);
