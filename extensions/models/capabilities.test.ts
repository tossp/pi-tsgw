import assert from "node:assert/strict";
import { test } from "node:test";
import { MINIMUM_PI_VERSION, supportsStablePi } from "./capabilities.ts";

test(`宿主基线：仅 Pi ${MINIMUM_PI_VERSION} 及以上稳定版本启用`, () => {
	for (const version of ["0.82.0", "1.2.0", "1.5.2", "1.9.1", "1.10.0", "1.11.0", "1.12.0-rc.1", "1.12.0-beta", "unknown", "1.12", ""]) {
		assert.equal(supportsStablePi(version), false, version);
	}
	for (const version of ["1.12.0", "1.12.1", "1.13.0", "2.0.0", "1.12.0+test"]) {
		assert.equal(supportsStablePi(version), true, version);
	}
});
