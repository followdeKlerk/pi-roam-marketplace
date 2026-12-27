import assert from "node:assert/strict";
import { it } from "node:test";
import { marketplaceRoute } from "../share.ts";

it("accepts only a single exact ID as a Marketplace route", () => {
	for (const id of [undefined, "@org/plugin", "demo.name", "constructor", "__proto__", "á.b", "one?two#three"])
		assert.deepEqual(marketplaceRoute.parse(marketplaceRoute.format(id)), { value: id, inner: [] });
	for (const bad of [
		["plugin"],
		["install", "id-a"],
		["plugin", "id-"],
		["plugin", "id-test", "install"],
		["plugin", "id-\n"],
		["plugin", `id-${"a".repeat(201)}`],
	])
		assert.equal(marketplaceRoute.parse(bad), undefined);
});
