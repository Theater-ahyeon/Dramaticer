import { CasConflictError, ReplayConflictError } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { HttpError } from "../src/http.js";
import { toBadRequest } from "../src/routes-common.js";

describe("server conflict error boundary (toBadRequest)", () => {
	it("preserves CasConflictError as HTTP 409 conflict with details", () => {
		const err = new CasConflictError({
			code: "CAS_CONFLICT",
			storyId: "story-1",
			expectedRevision: 1,
			actualRevision: 2,
			actualHeadId: "node-2",
		});
		const mapped = toBadRequest(err, "nodeId");
		expect(mapped).toBeInstanceOf(HttpError);
		expect(mapped.status).toBe(409);
		expect(mapped.code).toBe("conflict");
		expect(mapped.details).toEqual(err.details);
	});

	it("preserves ReplayConflictError as HTTP 409 conflict", () => {
		const err = new ReplayConflictError("后台重放进行中，禁止写入");
		const mapped = toBadRequest(err, "pages");
		expect(mapped).toBeInstanceOf(HttpError);
		expect(mapped.status).toBe(409);
		expect(mapped.code).toBe("conflict");
		expect(mapped.message).toBe("后台重放进行中，禁止写入");
	});

	it("preserves cross-realm branded ReplayConflictError and CasConflictError without relying on instanceof", () => {
		const crossRealmReplay = Object.assign(new Error("跨模块重放冲突"), {
			name: "ReplayConflictError",
			code: "REPLAY_CONFLICT",
			statusCode: 409,
		});
		const mappedReplay = toBadRequest(crossRealmReplay, "nodeId");
		expect(mappedReplay.status).toBe(409);
		expect(mappedReplay.code).toBe("conflict");

		const crossRealmCas = Object.assign(new Error("跨模块 CAS 冲突"), {
			name: "CasConflictError",
			code: "CAS_CONFLICT",
			statusCode: 409,
			details: {
				code: "CAS_CONFLICT",
				storyId: "story-1",
				actualRevision: 3,
			},
		});
		const mappedCas = toBadRequest(crossRealmCas, "nodeId");
		expect(mappedCas.status).toBe(409);
		expect(mappedCas.code).toBe("conflict");
		expect(mappedCas.details).toEqual(crossRealmCas.details);
	});

	it("still maps ordinary validation Error to HTTP 400 bad_request with field path", () => {
		const mapped = toBadRequest(new Error("格式无效"), "pages");
		expect(mapped.status).toBe(400);
		expect(mapped.code).toBe("bad_request");
		expect(mapped.message).toBe("格式无效");
		expect(mapped.details).toEqual({ path: "pages" });
	});
});
