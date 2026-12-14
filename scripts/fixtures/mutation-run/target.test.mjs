import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./target.mjs";

test("边界 2 必须到达 boundary", () => {
	assert.equal(classify(2), "boundary");
});
