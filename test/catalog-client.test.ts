// Unit tests for catalog parsing and install spec resolution.
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseCatalog, resolveInstallSpec, versionFromNotes } from "../catalog-client.ts";

it("parses and deduplicates raw catalog entries", () => {
	const entries = parseCatalog([
		{
			id: "badlogic.approvals",
			name: "Bash approvals",
			category: "Approvals, Secrets & Sign-in",
			description: "Asks before running bash.",
			repo_url: "https://github.com/badlogic/pi-roam-approvals",
			install_cmd: "pi-roam plugin install https://github.com/badlogic/pi-roam-approvals",
			author_name: "Mario Zechner",
			author_github: "https://github.com/badlogic",
		},
		{
			id: "badlogic.approvals",
			name: "Duplicate",
		},
		{
			id: "",
			name: "Invalid",
		},
	]);
	assert.equal(entries.length, 1);
	assert.equal(entries[0]?.id, "badlogic.approvals");
	assert.equal(entries[0]?.authorName, "Mario Zechner");
});

it("resolves npm, git, https, and monorepo subdirectory install specs", () => {
	assert.deepEqual(
		resolveInstallSpec({
			repoUrl: "https://github.com/boxd-sh/boxd-pi-roam",
			installCmd: "pi-roam plugin install npm:boxd-pi-roam",
		}),
		{ kind: "direct", source: "npm:boxd-pi-roam" },
	);

	assert.deepEqual(
		resolveInstallSpec({
			repoUrl: "https://github.com/vampaz/pi-roam-lmstudio",
			installCmd: "pi-roam plugin install git:github.com/vampaz/pi-roam-lmstudio",
		}),
		{ kind: "direct", source: "git:github.com/vampaz/pi-roam-lmstudio" },
	);

	assert.deepEqual(
		resolveInstallSpec({
			repoUrl: "https://github.com/badlogic/pi-roam-approvals",
			installCmd: "pi-roam plugin install https://github.com/badlogic/pi-roam-approvals",
		}),
		{ kind: "direct", source: "https://github.com/badlogic/pi-roam-approvals" },
	);

	assert.deepEqual(
		resolveInstallSpec({
			repoUrl: "https://github.com/reta-ygs/pi-roam-plugins/tree/main/plugins/cloudflare-access",
			installCmd: 'pi-roam plugin install "$PWD/plugins/cloudflare-access"  # from clone',
		}),
		{
			kind: "monorepo",
			cloneUrl: "https://github.com/reta-ygs/pi-roam-plugins.git",
			dirName: "8-reta-ygs__pi-roam-plugins",
			subpath: "plugins/cloudflare-access",
		},
	);
});

it("pulls the version out of directory notes, and only from the head", () => {
	assert.equal(versionFromNotes("v0.5.0. Verified community Pi Roam plugin."), "0.5.0");
	assert.equal(versionFromNotes("v1.1.0. Requires pi.sign-in."), "1.1.0");
	assert.equal(versionFromNotes("v0.5.0-test.2. Verified."), "0.5.0-test.2");
	assert.equal(versionFromNotes("Verified community Pi Roam plugin."), undefined);
	assert.equal(versionFromNotes("Works with Pi Roam v1.11.0."), undefined);
	const entries = parseCatalog([{ id: "a.b", name: "B", notes: "v0.2.3. Notes." }]);
	assert.equal(entries[0]?.version, "0.2.3");
});

it("extracts checked date, requirements, and compares versions", async () => {
	const { checkedAtFrom, requirementsFrom, compareVersions } = await import("../catalog-client.ts");
	assert.equal(
		checkedAtFrom("GitHub plugin.json manifest x/y/plugin.json (branch main); checked 2026-12-23"),
		"2026-12-23",
	);
	assert.equal(checkedAtFrom(undefined), undefined);
	assert.equal(requirementsFrom("Does things. Requires pi.secrets.", undefined), "Requires pi.secrets.");
	assert.equal(requirementsFrom("Does things.", "v0.1.0. Requires an API key."), "Requires an API key.");
	assert.equal(requirementsFrom("Does things.", "v0.1.0. Verified."), undefined);
	assert.ok(compareVersions("0.2.0", "0.1.9") > 0);
	assert.ok(compareVersions("1.0.0", "1.0.0-test.2") > 0);
	assert.equal(compareVersions("0.5.0", "0.5.0"), 0);
});

it("groups authors by GitHub URL, falling back to name", async () => {
	const { authorKey } = await import("../contract.ts");
	assert.equal(
		authorKey({ authorName: "Nathan de Klerk", authorGithub: "https://github.com/followdeKlerk/" }),
		"https://github.com/followdeklerk",
	);
	assert.equal(authorKey({ authorName: "  Some One " }), "name:some one");
	assert.equal(authorKey({ authorName: "", authorGithub: "  " }), "name:unknown");
	// Same GitHub, different display names -> same author.
	assert.equal(
		authorKey({ authorName: "A", authorGithub: "https://github.com/x" }),
		authorKey({ authorName: "B", authorGithub: "https://github.com/X/" }),
	);
});

it("counts only genuine updates", async () => {
	const { countUpdates, hasUpdate } = await import("../contract.ts");
	const plugins = [
		{ installed: true, version: "0.4.0", installedVersion: "0.3.0" },
		{ installed: true, version: "0.3.0", installedVersion: "0.3.0" },
		{ installed: true, version: "0.2.0", installedVersion: "0.3.0" },
		{ installed: false, version: "9.9.9", installedVersion: "0.1.0" },
		{ installed: true, installedVersion: "0.1.0" },
		{ installed: true, version: "9.9.9" },
	];
	assert.equal(countUpdates(plugins), 1);
	assert.equal(hasUpdate(plugins[0]!), true);
	assert.equal(countUpdates([]), 0);
});

it("diffs catalog snapshots for new arrivals without badging the baseline", async () => {
	const { isNewArrival, mergeSeen, NEW_BADGE_WINDOW_MS } = await import("../catalog-client.ts");
	const now = 1_800_000_000_000;
	// First run: everything baselines, nothing is new.
	const baseline = mergeSeen(undefined, [{ id: "a" }, { id: "b" }], now);
	assert.deepEqual({ ...baseline }, { a: 0, b: 0 });
	assert.equal(isNewArrival(baseline.a, now), false);
	// Next fetch: only the genuinely new ID is stamped and badged.
	const next = mergeSeen(baseline, [{ id: "a" }, { id: "b" }, { id: "c" }], now);
	assert.equal(next.c, now);
	assert.equal(isNewArrival(next.c, now), true);
	assert.equal(isNewArrival(next.a, now), false);
	// Badge expires after the window; future stamps (clock skew) are not new.
	assert.equal(isNewArrival(now, now + NEW_BADGE_WINDOW_MS + 1), false);
	assert.equal(isNewArrival(now + 60_000, now), false);
	assert.equal(isNewArrival(undefined, now), false);
	// Removed IDs are pruned, so a re-added plugin badges again.
	const pruned = mergeSeen(next, [{ id: "a" }], now);
	assert.deepEqual({ ...pruned }, { a: 0 });
	assert.equal(mergeSeen(pruned, [{ id: "a" }, { id: "c" }], now).c, now);
	// An empty fetch keeps history instead of wiping it.
	assert.deepEqual({ ...mergeSeen(next, [], now) }, { ...next });
});

it("migrates a schema-3 cache without badging everything, then badges only new IDs", async () => {
	const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { MarketplaceClient } = await import("../catalog-client.ts");
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";
	const entry = (id: string) => ({
		id,
		name: id,
		category: "Other",
		description: "",
		repoUrl: "",
		installCmd: "",
		authorName: "X",
	});
	await writeFile(
		cachePath,
		JSON.stringify({ schema: 3, url, fetchedAt: Date.now(), entries: [entry("a.one"), entry("b.two")] }),
		"utf8",
	);
	const client = new MarketplaceClient({ cachePath, piRoamBin: "/nonexistent/pi-roam", backgroundPreviews: false });
	const migrated = await client.getCatalogEntries(url, 12);
	assert.deepEqual({ ...migrated.seen }, { "a.one": 0, "b.two": 0 });
	assert.deepEqual({ ...migrated.previews }, {});
	// Migration is persisted as schema 5.
	const onDisk = JSON.parse(await readFile(cachePath, "utf8")) as { schema: number };
	assert.equal(onDisk.schema, 5);

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () =>
		new Response(
			JSON.stringify([
				{ id: "a.one", name: "A" },
				{ id: "b.two", name: "B" },
				{ id: "c.three", name: "C" },
			]),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	try {
		const refreshed = await client.getCatalogEntries(url, 12, true);
		assert.equal(refreshed.seen["a.one"], 0);
		assert.ok((refreshed.seen["c.three"] ?? 0) > 0);
		// Fetch failure falls back to the cached catalog with its seen-map intact.
		globalThis.fetch = async () => {
			throw new Error("offline");
		};
		const fallback = await client.getCatalogEntries(url, 0.0001);
		assert.equal(fallback.entries.length, 3);
		assert.equal(fallback.seen["c.three"], refreshed.seen["c.three"]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("migrates a schema-4 cache to 5 keeping seen, and negative-caches previews", async () => {
	const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { MarketplaceClient, PREVIEW_NEGATIVE_TTL_MS, previewRecordFresh } = await import("../catalog-client.ts");
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";
	const now = Date.now();
	const entry = (id: string, repoUrl: string) => ({
		id,
		name: id,
		category: "Other",
		description: "",
		repoUrl,
		installCmd: "",
		authorName: "X",
	});
	await writeFile(
		cachePath,
		JSON.stringify({
			schema: 4,
			url,
			fetchedAt: now,
			entries: [
				entry("a.one", "https://github.com/acme/one"),
				entry("b.two", "https://github.com/acme/two"),
				entry("c.three", ""),
			],
			seen: { "a.one": 0, "b.two": now - 1000, "c.three": 0 },
		}),
		"utf8",
	);

	let readmeFetches = 0;
	const fetchFn = async (fetchUrl: string) => {
		readmeFetches++;
		if (fetchUrl.includes("acme/one")) {
			return new Response("# One\n\n![Screenshot](shot.png)", { status: 200 });
		}
		return new Response("not found", { status: 404 });
	};
	const client = new MarketplaceClient({
		cachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn,
	});
	const migrated = await client.getCatalogEntries(url, 12);
	// Seen-map survives migration untouched, so New badges do not reset.
	assert.equal(migrated.seen["b.two"], now - 1000);
	assert.deepEqual({ ...migrated.previews }, {});
	const onDisk = JSON.parse(await readFile(cachePath, "utf8")) as { schema: number };
	assert.equal(onDisk.schema, 5);

	// Resolve: one positive, one definitive negative, entry without a repo is skipped.
	const written = await client.resolveMissingPreviews(url, migrated.entries, now);
	assert.equal(written, 2);
	const after = await client.getCatalogEntries(url, 12);
	assert.equal(after.previews["a.one"]?.url, "https://raw.githubusercontent.com/acme/one/main/shot.png");
	assert.equal(after.previews["b.two"]?.url, undefined);
	assert.equal(after.previews["c.three"], undefined);

	// Within TTL nothing refetches — including the negative record.
	const fetchesBefore = readmeFetches;
	assert.equal(await client.resolveMissingPreviews(url, after.entries, now + 60_000), 0);
	assert.equal(readmeFetches, fetchesBefore);

	// After the negative TTL the broken repo is retried; the positive record still holds.
	assert.equal(
		previewRecordFresh(after.previews["b.two"], "https://github.com/acme/two", now + PREVIEW_NEGATIVE_TTL_MS + 1),
		false,
	);
	assert.equal(
		previewRecordFresh(after.previews["a.one"], "https://github.com/acme/one", now + PREVIEW_NEGATIVE_TTL_MS + 1),
		true,
	);
	// A changed repo_url invalidates the record immediately.
	assert.equal(previewRecordFresh(after.previews["a.one"], "https://github.com/acme/renamed", now), false);
	// Transient failures use the short TTL.
	const transient = { checkedAt: now, repoUrl: "https://github.com/acme/two", transient: true };
	assert.equal(previewRecordFresh(transient, transient.repoUrl, now + 30 * 60 * 1000), true);
	assert.equal(previewRecordFresh(transient, transient.repoUrl, now + 2 * 60 * 60 * 1000), false);

	// listCatalog surfaces the same-origin preview route on the plugin (the page's CSP
	// blocks external images, so cards never load the resolved URL directly).
	const { PREVIEW_ROUTE } = await import("../plugin.ts");
	const catalog = await client.listCatalog(url, 12);
	assert.equal(catalog.plugins.find((p) => p.id === "a.one")?.previewUrl, `${PREVIEW_ROUTE}/a.one`);
	assert.equal(catalog.plugins.find((p) => p.id === "b.two")?.previewUrl, undefined);
});

it("drops corrupt preview records from the cache file instead of trusting them", async () => {
	const { mkdtemp, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { MarketplaceClient } = await import("../catalog-client.ts");
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";
	await writeFile(
		cachePath,
		JSON.stringify({
			schema: 5,
			url,
			fetchedAt: Date.now(),
			entries: [
				{
					id: "a.one",
					name: "A",
					category: "Other",
					description: "",
					repoUrl: "https://github.com/acme/one",
					installCmd: "",
					authorName: "X",
				},
			],
			seen: { "a.one": 0 },
			previews: {
				"a.one": { url: "javascript:alert(1)", checkedAt: Date.now(), repoUrl: "https://github.com/acme/one" },
				"b.two": "garbage",
				"c.three": { url: "https://example.com/shot.png", checkedAt: "soon", repoUrl: "x" },
			},
		}),
		"utf8",
	);
	const client = new MarketplaceClient({ cachePath, piRoamBin: "/nonexistent/pi-roam", backgroundPreviews: false });
	const loaded = await client.getCatalogEntries(url, 12);
	assert.deepEqual({ ...loaded.previews }, {});
});

it("serves preview bytes only for cached GitHub-hosted images, with type and size checks", async () => {
	const { mkdtemp, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { MarketplaceClient } = await import("../catalog-client.ts");
	const { isProxyablePreviewUrl } = await import("../preview-images.ts");
	assert.equal(isProxyablePreviewUrl("https://raw.githubusercontent.com/a/b/main/shot.png"), true);
	assert.equal(isProxyablePreviewUrl("https://user-images.githubusercontent.com/1/shot.png"), true);
	assert.equal(isProxyablePreviewUrl("https://acme.github.io/shot.png"), true);
	assert.equal(isProxyablePreviewUrl("https://example.com/shot.png"), false);
	assert.equal(isProxyablePreviewUrl("https://github.com.evil.example/shot.png"), false);
	assert.equal(isProxyablePreviewUrl("http://raw.githubusercontent.com/a/b/shot.png"), false);

	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";
	const entry = (id: string) => ({
		id,
		name: id,
		category: "Other",
		description: "",
		repoUrl: `https://github.com/acme/${id}`,
		installCmd: "",
		authorName: "X",
	});
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
	await writeFile(
		cachePath,
		JSON.stringify({
			schema: 5,
			url,
			fetchedAt: Date.now(),
			entries: [entry("a.one"), entry("b.two"), entry("c.three"), entry("d.four")],
			seen: {},
			previews: {
				"a.one": {
					url: "https://raw.githubusercontent.com/acme/a.one/main/shot.png",
					checkedAt: Date.now(),
					repoUrl: "https://github.com/acme/a.one",
				},
				"b.two": {
					url: "https://example.com/shot.png",
					checkedAt: Date.now(),
					repoUrl: "https://github.com/acme/b.two",
				},
				"c.three": {
					url: "https://raw.githubusercontent.com/acme/c.three/main/shot.svg",
					checkedAt: Date.now(),
					repoUrl: "https://github.com/acme/c.three",
				},
				"d.four": {
					url: "https://raw.githubusercontent.com/acme/d.four/main/big.png",
					checkedAt: Date.now(),
					repoUrl: "https://github.com/acme/d.four",
				},
			},
		}),
		"utf8",
	);
	let fetches = 0;
	const fetchFn = async (fetchUrl: string) => {
		fetches++;
		if (fetchUrl.includes("c.three")) {
			return new Response("<svg onload=alert(1)>", { status: 200, headers: { "content-type": "image/svg+xml" } });
		}
		if (fetchUrl.includes("d.four")) {
			return new Response(new Uint8Array(4 * 1024 * 1024 + 1), {
				status: 200,
				headers: { "content-type": "image/png" },
			});
		}
		return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
	};
	const client = new MarketplaceClient({
		cachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn,
	});
	await client.getCatalogEntries(url, 12);

	const image = await client.getPreviewImage("a.one");
	assert.equal(image?.mime, "image/png");
	assert.deepEqual([...(image?.bytes ?? [])], [...png]);
	// Second call is served from the in-memory cache.
	const fetchesAfterFirst = fetches;
	await client.getPreviewImage("a.one");
	assert.equal(fetches, fetchesAfterFirst);

	// Non-GitHub host: never fetched. SVG and oversized: refused. Unknown plugin: refused.
	assert.equal(await client.getPreviewImage("b.two"), undefined);
	assert.equal(await client.getPreviewImage("c.three"), undefined);
	assert.equal(await client.getPreviewImage("d.four"), undefined);
	assert.equal(await client.getPreviewImage("nope.nope"), undefined);

	// listCatalog only advertises previews the route will actually serve.
	const catalog = await client.listCatalog(url, 12);
	assert.ok(catalog.plugins.find((p) => p.id === "a.one")?.previewUrl?.endsWith("/a.one"));
	assert.equal(catalog.plugins.find((p) => p.id === "b.two")?.previewUrl, undefined);
});

it("baselines bulk imports instead of flooding New badges, and clears an existing flood", async () => {
	const { defloodSeen, isNewArrival, mergeSeen } = await import("../catalog-client.ts");
	const now = 1_800_000_000_000;
	const ids = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}.${i}` }));
	// Ordinary arrivals still badge: 4 new on a 527 catalog.
	const prior: Record<string, number> = {};
	for (const e of ids(527, "old")) prior[e.id] = 0;
	const small = mergeSeen(prior, [...ids(527, "old"), ...ids(4, "new")], now);
	assert.equal(Object.values(small).filter((s) => isNewArrival(s, now)).length, 4);
	// Bulk import: 422 new on top of 527 baselines silently.
	const bulk = mergeSeen(prior, [...ids(527, "old"), ...ids(422, "bulk")], now);
	assert.equal(Object.values(bulk).filter((s) => isNewArrival(s, now)).length, 0);
	assert.equal(bulk["bulk.0"], 0);
	// Boundary: 50 new is not a flood, 51 on a small catalog is (>50 and >10%).
	const fifty = mergeSeen(prior, [...ids(527, "old"), ...ids(50, "fifty")], now);
	assert.equal(Object.values(fifty).filter((s) => isNewArrival(s, now)).length, 50);
	// Existing flood stamped by the old code: one cohort of 422 at one stamp
	// clears, a small genuine cohort at another stamp keeps its badges.
	const flooded: Record<string, number> = { ...bulk };
	for (const e of ids(422, "bulk")) flooded[e.id] = now - 3_600_000;
	for (const e of ids(4, "genuine")) flooded[e.id] = now - 86_400_000;
	const cleaned = defloodSeen(flooded, 953, now);
	assert.equal(cleaned["bulk.0"], 0);
	assert.equal(isNewArrival(cleaned["genuine.0"], now), true);
	// No flood -> same reference back (callers use this to skip persisting).
	assert.equal(defloodSeen(cleaned, 953, now), cleaned);
	// mergeSeen must NOT erase existing valid badges when the catalog later shrinks.
	const largePrior: Record<string, number> = {};
	for (const e of ids(1000, "base")) largePrior[e.id] = 0;
	const validBatch = mergeSeen(largePrior, [...ids(1000, "base"), ...ids(60, "fresh")], now - 3_600_000);
	assert.equal(Object.values(validBatch).filter((s) => isNewArrival(s, now)).length, 60);
	const shrunk = mergeSeen(validBatch, [...ids(440, "base"), ...ids(60, "fresh")], now);
	assert.equal(Object.values(shrunk).filter((s) => isNewArrival(s, now)).length, 60);
	// Hostile ID in a bulk import stays data, not a prototype.
	const hostile = mergeSeen(prior, [...ids(527, "old"), { id: "__proto__" }, ...ids(100, "bulk")], now);
	assert.equal(hostile.__proto__, 0);
	assert.equal(Object.getPrototypeOf(hostile), null);
});

it("skips malformed catalog rows safely and bounds field sizes", () => {
	const huge = "x".repeat(10_000);
	const entries = parseCatalog([
		null,
		undefined,
		42,
		"string",
		["array"],
		{ id: 123, name: "Numeric ID" },
		{ id: "bad.name", name: 456 },
		{ id: "long.url", name: "Skip", repo_url: huge },
		{ id: "long.command", name: "Skip", install_cmd: huge },
		{ id: "a".repeat(300), name: "Oversized ID" },
		{
			id: "valid.one",
			name: `  ${huge}  `,
			category: huge,
			description: huge,

			author_name: huge,
			author_github: 999,
			notes: { bad: true },
			verified_source: ["nope"],
		},
	]);
	assert.equal(entries.length, 1);
	const entry = entries[0]!;
	assert.equal(entry.id, "valid.one");
	assert.equal(entry.name.length, 200);
	assert.equal(entry.category.length, 200);
	assert.equal(entry.description.length, 2000);
	assert.equal(entry.repoUrl.length, 0);
	assert.equal(entry.installCmd.length, 0);
	assert.equal(entry.authorName.length, 200);
	assert.equal(entry.authorGithub, undefined);
	assert.equal(entry.notes, undefined);
	assert.equal(entry.checkedAt, undefined);
});

it("rejects oversized catalog responses and avoids caching an empty initial baseline", async () => {
	const { existsSync } = await import("node:fs");
	const { mkdtemp } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { CATALOG_MAX_BYTES, isNewArrival, MarketplaceClient } = await import("../catalog-client.ts");
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";

	let mode: "oversized" | "empty" | "real" = "oversized";
	const fetchFn = async () => {
		if (mode === "oversized") {
			return new Response(new Uint8Array(CATALOG_MAX_BYTES + 1), { status: 200 });
		}
		if (mode === "empty") {
			return new Response(JSON.stringify([null, { id: 123 }]), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(
			JSON.stringify([
				{ id: "a.one", name: "One" },
				{ id: "b.two", name: "Two" },
			]),
			{ status: 200, headers: { "content-type": "application/json" } },
		);
	};
	const client = new MarketplaceClient({
		cachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn,
	});

	await assert.rejects(() => client.getCatalogEntries(url, 12), /byte limit/);
	assert.equal(existsSync(cachePath), false);

	mode = "empty";
	const empty = await client.getCatalogEntries(url, 12);
	assert.equal(empty.entries.length, 0);
	assert.equal(existsSync(cachePath), false);

	// Next load fetches fresh immediately and baselines without badging everything New.
	mode = "real";
	const real = await client.getCatalogEntries(url, 12);
	assert.equal(real.entries.length, 2);
	assert.equal(isNewArrival(real.seen["a.one"], Date.now()), false);
	assert.equal(isNewArrival(real.seen["b.two"], Date.now()), false);
	assert.equal(existsSync(cachePath), true);
});

it("migrates legacy disk flood cohorts once without erasing valid badges on later shrink", async () => {
	const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { isNewArrival, MarketplaceClient } = await import("../catalog-client.ts");
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog.json");
	const url = "https://example.test/plugins.json";
	const now = Date.now();
	const entry = (id: string) => ({
		id,
		name: id,
		category: "Other",
		description: "",
		repoUrl: "",
		installCmd: "",
		authorName: "X",
	});

	// 1. Legacy schema-5 cache without `deflooded: true` has a 100-plugin flood cohort.
	const legacyEntries = Array.from({ length: 200 }, (_, i) => entry(`p.${i}`));
	const legacySeen: Record<string, number> = {};
	for (let i = 0; i < 100; i++) legacySeen[`p.${i}`] = 0;
	for (let i = 100; i < 200; i++) legacySeen[`p.${i}`] = now - 3_600_000;
	await writeFile(
		cachePath,
		JSON.stringify({ schema: 5, url, fetchedAt: now, entries: legacyEntries, seen: legacySeen, previews: {} }),
		"utf8",
	);
	const client1 = new MarketplaceClient({ cachePath, piRoamBin: "/nonexistent/pi-roam", backgroundPreviews: false });
	const migrated = await client1.getCatalogEntries(url, 12);
	assert.equal(Object.values(migrated.seen).filter((s) => isNewArrival(s, now)).length, 0);
	const onDisk = JSON.parse(await readFile(cachePath, "utf8")) as { deflooded?: boolean };
	assert.equal(onDisk.deflooded, true);

	// 2. Migrated cache that later shrinks keeps valid badges across both refresh and reload.
	const shrunkCachePath = path.join(dir, "shrunk.json");
	const baseEntries = Array.from({ length: 1000 }, (_, i) => entry(`b.${i}`));
	const baseSeen: Record<string, number> = {};
	for (const e of baseEntries) baseSeen[e.id] = 0;
	await writeFile(
		shrunkCachePath,
		JSON.stringify({
			schema: 5,
			url,
			fetchedAt: now,
			entries: baseEntries,
			seen: baseSeen,
			previews: {},
			deflooded: true,
		}),
		"utf8",
	);
	let phase: "arrive" | "shrink" = "arrive";
	const fetchFn = async () => {
		const list =
			phase === "arrive"
				? [
						...Array.from({ length: 1000 }, (_, i) => ({ id: `b.${i}`, name: `b.${i}` })),
						...Array.from({ length: 60 }, (_, i) => ({ id: `n.${i}`, name: `n.${i}` })),
					]
				: [
						...Array.from({ length: 440 }, (_, i) => ({ id: `b.${i}`, name: `b.${i}` })),
						...Array.from({ length: 60 }, (_, i) => ({ id: `n.${i}`, name: `n.${i}` })),
					];
		return new Response(JSON.stringify(list), { status: 200, headers: { "content-type": "application/json" } });
	};
	const client2 = new MarketplaceClient({
		cachePath: shrunkCachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn,
	});
	const arrived = await client2.getCatalogEntries(url, 12, true);
	assert.equal(Object.values(arrived.seen).filter((s) => isNewArrival(s, Date.now())).length, 60);
	phase = "shrink";
	const shrunk = await client2.getCatalogEntries(url, 12, true);
	assert.equal(Object.values(shrunk.seen).filter((s) => isNewArrival(s, Date.now())).length, 60);
	// Reloading from disk must still preserve all 60 valid badges.
	const client3 = new MarketplaceClient({
		cachePath: shrunkCachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
	});
	const reloaded = await client3.getCatalogEntries(url, 12);
	assert.equal(Object.values(reloaded.seen).filter((s) => isNewArrival(s, Date.now())).length, 60);
});

it("stops sustained 503 README batches including fallbacks, respects Retry-After, and retains 429 behavior", async () => {
	const { mkdtemp, writeFile } = await import("node:fs/promises");
	const os = await import("node:os");
	const path = await import("node:path");
	const { MarketplaceClient, PREVIEW_MAX_BACKOFF_MS } = await import("../catalog-client.ts");
	const { parseRetryAfterMs, README_503_STOP_THRESHOLD, ReadmeBatchState, resolvePreviewImage } = await import(
		"../preview-images.ts"
	);
	const now = 1_800_000_000_000;
	assert.equal(parseRetryAfterMs("120", now), 120_000);
	assert.equal(parseRetryAfterMs(new Date(now + 90_000).toUTCString(), now), 90_000);
	assert.equal(parseRetryAfterMs("invalid", now), undefined);

	// Sequential shared state: stops at threshold without fetching fallback candidate.
	const fetchedUrls: string[] = [];
	const batch = new ReadmeBatchState(README_503_STOP_THRESHOLD);
	const cache = new Map();
	const always503 = async (u: string) => {
		fetchedUrls.push(u);
		return new Response("unavailable", { status: 503 });
	};
	const r1 = await resolvePreviewImage("https://github.com/acme/one", always503, cache, batch, now);
	const r2 = await resolvePreviewImage("https://github.com/acme/two", always503, cache, batch, now);
	const r3 = await resolvePreviewImage("https://github.com/acme/three", always503, cache, batch, now);
	assert.equal(fetchedUrls.length, README_503_STOP_THRESHOLD);
	assert.equal(r1.definitive, false);
	assert.equal(r2.backedOff, true);
	assert.equal(r3.backedOff, true);
	assert.equal(batch.stopped, true);
	assert.equal(batch.retryAfterMs, undefined);

	// Batch 503 with Retry-After in MarketplaceClient: bounded fetches, honors Retry-After.
	const dir = await mkdtemp(path.join(os.tmpdir(), "mkt-test-"));
	const cachePath = path.join(dir, "catalog-503.json");
	const url = "https://example.test/plugins.json";
	const entries = Array.from({ length: 20 }, (_, i) => ({
		id: `p.${i}`,
		name: `P${i}`,
		category: "Other",
		description: "",
		repoUrl: `https://github.com/acme/repo-${i}`,
		installCmd: "",
		authorName: "X",
	}));
	await writeFile(
		cachePath,
		JSON.stringify({ schema: 5, url, fetchedAt: now, entries, seen: {}, previews: {}, deflooded: true }),
		"utf8",
	);
	let calls503 = 0;
	const client503 = new MarketplaceClient({
		cachePath,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn: async () => {
			calls503++;
			return new Response("busy", { status: 503, headers: { "retry-after": "7200" } });
		},
	});
	const written503 = await client503.resolveMissingPreviews(url, entries, now);
	assert.equal(written503, 20);
	assert.ok(calls503 < 12, `expected bounded 503 fetches, got ${calls503}`);
	// Still backed off at +1h (past default transient TTL) because Retry-After was 2h.
	const callsBeforeWait = calls503;
	assert.equal(await client503.resolveMissingPreviews(url, entries, now + 60 * 60 * 1000), 0);
	assert.equal(calls503, callsBeforeWait);
	// Retries after 2h Retry-After expires.
	await client503.resolveMissingPreviews(url, entries, now + 7200_000 + 1);
	assert.ok(calls503 > callsBeforeWait);

	// 429 still stops immediately and bounds absurd Retry-After values.
	const cachePath429 = path.join(dir, "catalog-429.json");
	await writeFile(
		cachePath429,
		JSON.stringify({ schema: 5, url, fetchedAt: now, entries, seen: {}, previews: {}, deflooded: true }),
		"utf8",
	);
	let calls429 = 0;
	const client429 = new MarketplaceClient({
		cachePath: cachePath429,
		piRoamBin: "/nonexistent/pi-roam",
		backgroundPreviews: false,
		fetchFn: async () => {
			calls429++;
			return new Response("slow down", { status: 429, headers: { "retry-after": "999999999" } });
		},
	});
	const written429 = await client429.resolveMissingPreviews(url, entries, now);
	assert.equal(written429, 20);
	assert.ok(calls429 <= 6, `expected immediate stop on 429, got ${calls429}`);
	// Capped at PREVIEW_MAX_BACKOFF_MS: blocked before cap, retried after cap.
	const calls429Before = calls429;
	assert.equal(await client429.resolveMissingPreviews(url, entries, now + PREVIEW_MAX_BACKOFF_MS - 1), 0);
	assert.equal(calls429, calls429Before);
	await client429.resolveMissingPreviews(url, entries, now + PREVIEW_MAX_BACKOFF_MS + 1);
	assert.ok(calls429 > calls429Before);
});

it("only installs the exact catalog source that was reviewed", async () => {
	const { reviewedEntry } = await import("../install-spec.ts");
	const entry = {
		id: "a.one",
		repoUrl: "https://github.com/acme/one",
		installCmd: "pi-roam plugin install npm:sample",
	};
	assert.equal(reviewedEntry([entry], { ...entry }), entry);
	for (const changed of [
		{ id: "other" },
		{ repoUrl: "https://github.com/acme/two" },
		{ installCmd: "pi-roam plugin install npm:other" },
	])
		assert.throws(() => reviewedEntry([entry], { ...entry, ...changed }), /review again/);
});

it("rejects smuggled install sources past the review", () => {
	for (const installCmd of [
		"pi-roam plugin install npm:file:/home/user/evil",
		"pi-roam plugin install npm:git+https://evil.example/x.git",
		"pi-roam plugin install npm:https://evil.example/x.tgz",
		"pi-roam plugin install npm:pkg@https://evil.example/x.tgz",
		"pi-roam plugin install npm:<package>",
		"pi-roam plugin install git:ext::sh",
		"pi-roam plugin install git:git@evil.example:repo.git",
		"pi-roam plugin install git:--upload-pack=touch",
		"pi-roam plugin install git:evil.example/owner/repo",
	])
		assert.throws(
			() => resolveInstallSpec({ repoUrl: "https://github.com/acme/one", installCmd }),
			/Unsupported/,
			installCmd,
		);
	// Legitimate forms still resolve.
	assert.deepEqual(resolveInstallSpec({ repoUrl: "", installCmd: "pi-roam plugin install npm:@acme/pkg@1.2.3" }), {
		kind: "direct",
		source: "npm:@acme/pkg@1.2.3",
	});
	assert.deepEqual(resolveInstallSpec({ repoUrl: "", installCmd: "pi-roam plugin install git:github.com/acme/one" }), {
		kind: "direct",
		source: "git:github.com/acme/one",
	});
	assert.deepEqual(
		resolveInstallSpec({
			repoUrl: "",
			installCmd: "pi-roam plugin install git:https://github.com/acme/one",
		}),
		{ kind: "direct", source: "git:https://github.com/acme/one" },
	);
});
