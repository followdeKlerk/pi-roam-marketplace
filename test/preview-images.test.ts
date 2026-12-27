// Unit tests for preview-image extraction, repo URL parsing, and collection structure.
import assert from "node:assert/strict";
import { it } from "node:test";
import { COLLECTIONS, validateCollections } from "../collections.ts";
import { extractPreviewImage, parseRepoUrl, readmeCandidates, resolvePreviewImage } from "../preview-images.ts";

const README = "https://raw.githubusercontent.com/acme/widget/main/README.md";
const SUB_README = "https://raw.githubusercontent.com/acme/monorepo/main/plugins/widget/README.md";

it("extracts relative, absolute, and HTML preview images", () => {
	assert.equal(
		extractPreviewImage("# Widget\n\n![Screenshot](docs/shot.png)\n", README),
		"https://raw.githubusercontent.com/acme/widget/main/docs/shot.png",
	);
	assert.equal(extractPreviewImage("![Demo](https://example.com/demo.webp)", README), "https://example.com/demo.webp");
	assert.equal(
		extractPreviewImage('<img src="assets/preview.jpg" width="800" alt="Preview">', README),
		"https://raw.githubusercontent.com/acme/widget/main/assets/preview.jpg",
	);
	assert.equal(
		extractPreviewImage("[![Screenshot](shot.png)](https://example.com)", README),
		"https://raw.githubusercontent.com/acme/widget/main/shot.png",
	);
	// A subfolder README may reference images elsewhere in the same repo.
	assert.equal(
		extractPreviewImage("![Shot](../../docs/shot.png)", SUB_README),
		"https://raw.githubusercontent.com/acme/monorepo/main/docs/shot.png",
	);
	// GitHub attachment URLs have no extension and are trusted.
	assert.equal(
		extractPreviewImage("![Shot](https://github.com/user-attachments/assets/abc-123)", README),
		"https://github.com/user-attachments/assets/abc-123",
	);
});

it("skips badges, shields, logos, tiny images, and code fences", () => {
	const md = [
		"![CI](https://github.com/acme/widget/actions/workflows/ci.yml/badge.svg)",
		"![Version](https://img.shields.io/badge/version-1.0-blue)",
		"![Logo](logo.png)",
		'<img src="icon.png" width="32" height="32">',
		"```md",
		"![Example](example.png)",
		"```",
		"![Screenshot](real-shot.png)",
	].join("\n");
	assert.equal(extractPreviewImage(md, README), "https://raw.githubusercontent.com/acme/widget/main/real-shot.png");
	assert.equal(extractPreviewImage("![Badge](https://badgen.net/npm/v/widget)", README), undefined);
	assert.equal(extractPreviewImage('<img src="shot.png" width="64">', README), undefined);
	assert.equal(extractPreviewImage("no images here", README), undefined);
});

it("rejects non-https and cross-repo image URLs", () => {
	assert.equal(extractPreviewImage("![Shot](http://example.com/shot.png)", README), undefined);
	assert.equal(extractPreviewImage("![Shot](javascript:alert(1))", README), undefined);
	assert.equal(extractPreviewImage("![Shot](data:image/png;base64,AAAA)", README), undefined);
	// Relative paths escaping into another repository on the raw host are refused.
	assert.equal(extractPreviewImage("![Shot](../../../other/repo/main/shot.png)", README), undefined);
	assert.equal(extractPreviewImage("![Shot](/other/repo/main/shot.png)", README), undefined);
});

it("parses only safe github.com repo URLs and derives README candidates", () => {
	assert.deepEqual(parseRepoUrl("https://github.com/acme/widget"), { owner: "acme", repo: "widget" });
	assert.deepEqual(parseRepoUrl("https://github.com/acme/widget/"), { owner: "acme", repo: "widget" });
	assert.deepEqual(parseRepoUrl("https://github.com/acme/monorepo/tree/main/plugins/widget"), {
		owner: "acme",
		repo: "monorepo",
		branch: "main",
		subpath: "plugins/widget",
	});
	assert.equal(parseRepoUrl("https://www.npmjs.com/package/widget"), undefined);
	assert.equal(parseRepoUrl("https://github.com/acme"), undefined);
	assert.equal(parseRepoUrl("http://github.com/acme/widget"), undefined);
	assert.equal(parseRepoUrl("https://github.com/acme/monorepo/tree/main/../secret"), undefined);
	assert.equal(parseRepoUrl("https://evil.example.com/acme/widget"), undefined);
	assert.equal(parseRepoUrl(""), undefined);

	assert.deepEqual(readmeCandidates({ owner: "acme", repo: "widget" }), [
		"https://raw.githubusercontent.com/acme/widget/main/README.md",
		"https://raw.githubusercontent.com/acme/widget/master/README.md",
	]);
	assert.deepEqual(readmeCandidates({ owner: "acme", repo: "monorepo", branch: "dev", subpath: "plugins/widget" }), [
		"https://raw.githubusercontent.com/acme/monorepo/dev/plugins/widget/README.md",
		"https://raw.githubusercontent.com/acme/monorepo/dev/README.md",
	]);
});

function fakeResponse(status: number, body: string, url = ""): Response {
	return {
		status,
		headers: new Headers(),
		ok: status >= 200 && status < 300,
		url,
		body: null,
		text: async () => body,
	} as unknown as Response;
}

it("resolves previews with fallbacks, definitive negatives, and rate-limit stop", async () => {
	// main 404s, master has the screenshot.
	const fallback = await resolvePreviewImage("https://github.com/acme/widget", async (url) =>
		url.includes("/main/") ? fakeResponse(404, "") : fakeResponse(200, "![Shot](shot.png)"),
	);
	assert.equal(fallback.url, "https://raw.githubusercontent.com/acme/widget/master/shot.png");
	assert.equal(fallback.definitive, true);

	// No README anywhere: definitive negative, safe to cache.
	const missing = await resolvePreviewImage("https://github.com/acme/widget", async () => fakeResponse(404, ""));
	assert.deepEqual(missing, { definitive: true });

	// README without a suitable image: also definitive.
	const noImage = await resolvePreviewImage("https://github.com/acme/widget", async () =>
		fakeResponse(200, "# Widget\nNo screenshots."),
	);
	assert.deepEqual(noImage, { definitive: true });

	// Network failure: not definitive, retry soon.
	const offline = await resolvePreviewImage("https://github.com/acme/widget", async () => {
		throw new Error("offline");
	});
	assert.equal(offline.definitive, false);
	assert.equal(offline.url, undefined);

	// Rate limited: caller must stop resolving further entries.
	const limited = await resolvePreviewImage("https://github.com/acme/widget", async () => fakeResponse(429, ""));
	assert.equal(limited.rateLimited, true);

	// A redirect off the raw host is never trusted.
	const redirected = await resolvePreviewImage("https://github.com/acme/widget", async () =>
		fakeResponse(200, "![Shot](shot.png)", "https://evil.example.com/README.md"),
	);
	assert.equal(redirected.url, undefined);
	assert.equal(redirected.definitive, false);

	// Non-GitHub repo URLs never fetch at all.
	let fetches = 0;
	const skipped = await resolvePreviewImage("https://www.npmjs.com/package/widget", async () => {
		fetches++;
		return fakeResponse(200, "");
	});
	assert.deepEqual(skipped, { definitive: true });
	assert.equal(fetches, 0);
});

it("ships structurally sound collections", () => {
	assert.deepEqual(validateCollections(COLLECTIONS), []);
	assert.ok(COLLECTIONS.length >= 3);
	for (const collection of COLLECTIONS) assert.ok(collection.pluginIds.length >= 3, collection.id);
	// The validator catches duplicates and empties.
	assert.ok(
		validateCollections([
			{ id: "a", title: "A", blurb: "", pluginIds: ["x.y", "x.y"] },
			{ id: "a", title: "A2", blurb: "", pluginIds: [] },
		]).length >= 3,
	);
});
