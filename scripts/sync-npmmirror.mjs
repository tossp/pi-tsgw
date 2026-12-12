import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { name, version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const official = "https://registry.npmjs.org";
const mirror = "https://registry.npmmirror.com";

async function waitForShasum(registry, timeoutMs, expected) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${registry}/${name}`, {
        headers: { accept: "application/vnd.npm.install-v1+json", "cache-control": "no-cache" },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const metadata = await response.json();
        const shasum = metadata.versions?.[version]?.dist?.shasum;
        if (shasum && (expected === undefined || shasum === expected)) return shasum;
      }
    } catch {
      // 读取暂不可用时，在本阶段的时间预算内继续等待。
    }
    await delay(Math.max(0, Math.min(15_000, deadline - Date.now())));
  }
}

try {
  const shasum = await waitForShasum(official, 5 * 60_000);
  if (!shasum) throw new Error("等待 npm 官方源公开本次版本超时，未请求镜像同步");

  const response = await fetch(`https://registry-direct.npmmirror.com/-/package/${name}/syncs`, {
    method: "PUT",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`镜像同步请求失败（HTTP ${response.status}）`);
  const task = await response.json();
  if (task.ok !== true) throw new Error("镜像未接受同步请求");
  console.log(`镜像同步请求已受理（任务 ${task.id}）`);

  if (!(await waitForShasum(mirror, 6 * 60_000, shasum))) {
    throw new Error("等待国内源返回本次版本及匹配的摘要超时");
  }
  console.log(`${name}@${version} 已在 npmmirror 可读，摘要与 npm 官方源一致`);
} catch (error) {
  console.error(`::warning::${name}@${version} 未确认镜像同步：${error.message}`);
  process.exitCode = 1;
}
