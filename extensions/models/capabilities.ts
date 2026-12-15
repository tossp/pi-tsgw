export const MINIMUM_PI_VERSION = "1.10.0";
const [minMajor, minMinor, minPatch] = MINIMUM_PI_VERSION.split(".").map(Number) as [number, number, number];

/** 只判断稳定版宿主基线，不读取宿主运行时或用户配置。 */
export function supportsStablePi(version: string): boolean {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/.exec(version);
	if (!match) return false;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	if (major !== minMajor) return major > minMajor;
	if (minor !== minMinor) return minor > minMinor;
	return patch >= minPatch;
}

export const supportsImageModels = supportsStablePi;
export const supportsClassifierModels = supportsStablePi;
