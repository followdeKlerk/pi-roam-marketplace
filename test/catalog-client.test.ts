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
