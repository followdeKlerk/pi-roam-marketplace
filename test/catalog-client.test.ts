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
			dirName: "reta-ygs__pi-roam-plugins",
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
	const client = new MarketplaceClient({ cachePath, piRoamBin: "/nonexistent/pi-roam" });
	const migrated = await client.getCatalogEntries(url, 12);
	assert.deepEqual({ ...migrated.seen }, { "a.one": 0, "b.two": 0 });
	// Migration is persisted as schema 4.
	const onDisk = JSON.parse(await readFile(cachePath, "utf8")) as { schema: number };
	assert.equal(onDisk.schema, 4);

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
