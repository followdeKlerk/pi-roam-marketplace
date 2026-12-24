// Server tests for MarketplaceKind: defaults, Editor configure, and Viewer read-only access.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_MARKETPLACE_CONFIG, MarketplaceKind } from "../contract.ts";
import { marketplacePlugin } from "../plugin.ts";
import marketplaceServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof MarketplaceKind>;
beforeEach(async () => {
	k = await kindServer(
		{ name: marketplacePlugin.name, root: ROOT, server: marketplaceServer },
		MarketplaceKind,
		context,
	);
});
afterEach(() => k.close());

it("starts with 12-hour defaults and lets an Editor configure URL and interval", async () => {
	const ann = await k.person("Ann");
	const ws = await k.workspace(ids.session("mkt1"));
	const dir = await k.thingIn(ws);
	await k.role(ws, dir, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, ws, dir, async (ref, ctx) => {
		await until(ref.catalogUrl!, (v) => v === DEFAULT_MARKETPLACE_CONFIG.catalogUrl, within("default url", ctx));
		await until(ref.refreshHours!, (v) => v === 12, within("default hours", ctx));

		await ref.configure!({ refreshHours: 6 }, ctx);
		await until(ref.refreshHours!, (v) => v === 6, within("updated hours", ctx));
	});
});

it("lets a Viewer browse marketplace state without install or configure", async () => {
	const ann = await k.person("Ann");
	const ws = await k.workspace(ids.session("mkt2"));
	const dir = await k.thingIn(ws);
	await k.role(ws, dir, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, ws, dir, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		assert.equal(ref.installPlugin, undefined);
		assert.equal(ref.removePlugin, undefined);
		assert.ok(ref.listCatalog !== undefined);
		await until(ref.refreshHours!, (v) => v === 12, within("hours", ctx));
	});
});
