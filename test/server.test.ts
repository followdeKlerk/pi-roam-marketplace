// Server tests for MarketplaceKind: defaults, Editor configure, and Viewer read-only access.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_MARKETPLACE_CONFIG, MAX_SAVED_IDS, MarketplaceKind } from "../contract.ts";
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
		assert.ok(ref.listSaved !== undefined);
		assert.ok(ref.setSaved !== undefined);
		await until(ref.refreshHours!, (v) => v === 12, within("hours", ctx));
	});
});

it("keeps saved bookmarks private per person and lets a Viewer manage only their own", async () => {
	const ann = await k.person("Ann");
	const bob = await k.person("Bob");
	const ws = await k.workspace(ids.session("mkt-privacy"));
	const dir = await k.thingIn(ws);
	await k.role(ws, dir, { kind: "person", person: ann.person }, "editor");
	await k.role(ws, dir, { kind: "person", person: bob.person }, "viewer");

	const catalogUrl = DEFAULT_MARKETPLACE_CONFIG.catalogUrl;
	await k.holding(ann, ws, dir, async (ref, ctx) => {
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: [] });
		assert.deepEqual(await ref.setSaved!({ id: "alpha", saved: true, catalogUrl }, ctx), { ids: ["alpha"] });
		assert.deepEqual(await ref.setSaved!({ id: "alpha", saved: true, catalogUrl }, ctx), { ids: ["alpha"] });
	});

	await k.holding(bob, ws, dir, async (ref, ctx) => {
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: [] });
		assert.deepEqual(await ref.setSaved!({ id: "beta", saved: true, catalogUrl }, ctx), { ids: ["beta"] });
		assert.deepEqual(await ref.setSaved!({ id: "alpha", saved: false, catalogUrl }, ctx), { ids: ["beta"] });
		assert.deepEqual(await ref.setSaved!({ id: "beta", saved: false, catalogUrl }, ctx), { ids: [] });
		assert.deepEqual(await ref.setSaved!({ id: "beta", saved: false, catalogUrl }, ctx), { ids: [] });
	});

	await k.holding(ann, ws, dir, async (ref, ctx) => {
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: ["alpha"] });
	});
});

it("scopes saved bookmarks per directory thing and catalogUrl and rejects stale writes", async () => {
	const ann = await k.person("Ann");
	const ws = await k.workspace(ids.session("mkt-scope"));
	const dir1 = await k.thingIn(ws);
	const second = await k.workspace(ids.session("mkt-scope2"));
	const dir2 = await k.thingIn(second);
	await k.role(ws, dir1, { kind: "person", person: ann.person }, "editor");
	await k.role(second, dir2, { kind: "person", person: ann.person }, "editor");

	const defaultUrl = DEFAULT_MARKETPLACE_CONFIG.catalogUrl;
	const customUrl = "https://example.com/custom-plugins.json";

	await k.holding(ann, ws, dir1, async (ref, ctx) => {
		assert.deepEqual(await ref.setSaved!({ id: "dir1-default", saved: true, catalogUrl: defaultUrl }, ctx), {
			ids: ["dir1-default"],
		});
		await ref.configure!({ catalogUrl: customUrl }, ctx);
		await assert.rejects(() => ref.setSaved!({ id: "stale-write", saved: true, catalogUrl: defaultUrl }, ctx));
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: [] });
		assert.deepEqual(await ref.setSaved!({ id: "dir1-custom", saved: true, catalogUrl: customUrl }, ctx), {
			ids: ["dir1-custom"],
		});
		await ref.configure!({ catalogUrl: defaultUrl }, ctx);
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: ["dir1-default"] });
	});

	await k.holding(ann, second, dir2, async (ref, ctx) => {
		assert.deepEqual(await ref.listSaved!({}, ctx), { ids: [] });
		assert.deepEqual(await ref.setSaved!({ id: "dir2-default", saved: true, catalogUrl: defaultUrl }, ctx), {
			ids: ["dir2-default"],
		});
	});
});

it("caps saved plugin IDs while keeping existing saves idempotent", async () => {
	const ann = await k.person("Ann");
	const ws = await k.workspace(ids.session("mkt-cap"));
	const dir = await k.thingIn(ws);
	await k.role(ws, dir, { kind: "person", person: ann.person }, "viewer");

	const catalogUrl = DEFAULT_MARKETPLACE_CONFIG.catalogUrl;
	await k.holding(ann, ws, dir, async (ref, ctx) => {
		for (let i = 0; i < MAX_SAVED_IDS; i++) {
			await ref.setSaved!({ id: `plugin-${i}`, saved: true, catalogUrl }, ctx);
		}
		const full = await ref.setSaved!({ id: "plugin-0", saved: true, catalogUrl }, ctx);
		assert.equal(full.ids.length, MAX_SAVED_IDS);

		await assert.rejects(() => ref.setSaved!({ id: "plugin-overflow", saved: true, catalogUrl }, ctx));

		const afterRemove = await ref.setSaved!({ id: "plugin-0", saved: false, catalogUrl }, ctx);
		assert.equal(afterRemove.ids.length, MAX_SAVED_IDS - 1);
		const afterAdd = await ref.setSaved!({ id: "plugin-overflow", saved: true, catalogUrl }, ctx);
		assert.equal(afterAdd.ids.length, MAX_SAVED_IDS);
	});
});
