// Publish-your-plugin submission generation and install-profile export/import.
// Pure and view-safe: no node imports, no network, no tokens. Imported profile
// data is only ever used to pick catalog IDs — install commands and sources
// always come from the catalog entry itself, never from the imported file.

export const DIRECTORY_REPO = "exomoon0/pi-roam-directory";
export const PROFILE_FORMAT = "ndk.marketplace.profile";
export const PROFILE_VERSION = 1;
/** Hard caps so a hostile or accidental import cannot wedge the page. */
export const MAX_PROFILE_CHARS = 262_144;
export const MAX_PROFILE_ENTRIES = 1_000;

const PLUGIN_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
// Catalog IDs are looser than new-plugin IDs (single segment, capitals, underscores all occur),
// and an exported profile must always re-import, so accept the catalog shape here.
const CATALOG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GITHUB_USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

// ---------------------------------------------------------------------------
// Submit a plugin to the directory
// ---------------------------------------------------------------------------

export interface SubmissionInput {
	readonly name: string;
	readonly id: string;
	readonly category: string;
	readonly description: string;
	readonly repoUrl: string;
	readonly installCmd: string;
	readonly authorName: string;
	readonly authorGithub: string;
	/** Optional manifest version, e.g. "0.1.0". */
	readonly version?: string;
}

/** One data/plugins.json entry, in the directory's field order. */
export interface DirectoryEntry {
	readonly id: string;
	readonly name: string;
	readonly scope: "pi-roam";
	readonly category: string;
	readonly description: string;
	readonly repo_url: string;
	readonly demo_url: null;
	readonly install_cmd: string;
	readonly author_name: string;
	readonly author_github: string;
	readonly verified_source: string;
	readonly notes: string;
}

export interface Submission {
	readonly entry: DirectoryEntry;
	/** Pretty-printed JSON object to paste into data/plugins.json. */
	readonly jsonText: string;
	/** Markdown table row to paste into the category table in README.md. */
	readonly readmeRow: string;
	/** Pre-filled new-issue URL (GitHub cannot pre-fill a PR that edits existing files). */
	readonly issueUrl: string;
	/** Edit pages for the two files a submission PR must touch; GitHub offers to fork. */
	readonly editJsonUrl: string;
	readonly editReadmeUrl: string;
}

export type SubmissionResult =
	| { readonly ok: true; readonly submission: Submission }
	| { readonly ok: false; readonly errors: readonly string[] };

function clean(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/** Escape text for a Markdown table cell: pipes, brackets, backticks, angle brackets. */
function escapeCell(value: string): string {
	return clean(value)
		.replace(/\\/g, "\\\\")
		.replace(/\|/g, "\\|")
		.replace(/([[\]`<>])/g, "\\$1");
}

/** Normalise "user", "@user" or "https://github.com/user" to the profile URL, else undefined. */
export function normalizeAuthorGithub(value: string): string | undefined {
	const trimmed = value.trim().replace(/^@/, "");
	const match = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/?$/.exec(trimmed);
	if (match === null || !GITHUB_USER.test(match[1] ?? "")) return undefined;
	return `https://github.com/${match[1]}`;
}

/** True for an https://github.com/<owner>/<repo> URL (subpaths like /tree/main/x allowed). */
export function isGithubRepoUrl(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		return false;
	}
	if (url.protocol !== "https:" || url.hostname !== "github.com") return false;
	if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return false;
	const parts = url.pathname.split("/").filter((p) => p.length > 0);
	if (parts.length < 2) return false;
	return parts.every((p) => /^[A-Za-z0-9._~-]+$/.test(p) && p !== "." && p !== "..");
}

/**
 * Validate a submission against the directory's rules. `categories` are the
 * catalog's existing categories; `existingIds` (when given) rejects IDs that
 * are already listed. Returns human-readable errors, empty when valid.
 */
export function validateSubmission(
	input: SubmissionInput,
	categories: readonly string[],
	existingIds?: ReadonlySet<string>,
): string[] {
	const errors: string[] = [];
	const name = clean(input.name);
	const id = input.id.trim();
	const description = clean(input.description);
	const repoUrl = input.repoUrl.trim();
	const installCmd = input.installCmd.trim();
	const authorName = clean(input.authorName);
	const version = (input.version ?? "").trim();

	if (name.length === 0) errors.push("Name is required.");
	else if (name.length > 80) errors.push("Name must be 80 characters or fewer.");

	if (!PLUGIN_ID.test(id) || id.length > 64) {
		errors.push("Plugin ID must be dot-separated lowercase kebab-case, e.g. you.my-plugin (64 characters max).");
	} else if (id.startsWith("pi.") || id.startsWith("earendil.")) {
		errors.push("Plugin IDs starting with pi. or earendil. are reserved for built-ins.");
	} else if (existingIds?.has(id) === true) {
		errors.push(`"${id}" is already in the directory.`);
	}

	if (!categories.includes(input.category)) {
		errors.push("Pick a category from the directory's existing categories.");
	}

	if (description.length === 0) errors.push("Description is required.");
	else if (description.length > 300) errors.push("Description must be 300 characters or fewer.");

	if (!isGithubRepoUrl(repoUrl)) {
		errors.push("Repository URL must be an https://github.com/<owner>/<repo> URL.");
	} else if (repoUrl.length > 300) {
		errors.push("Repository URL must be 300 characters or fewer.");
	}

	if (!installCmd.startsWith("pi-roam plugin install ") || installCmd.length > 300) {
		errors.push('Install command must start with "pi-roam plugin install " (300 characters max).');
	} else if (/[\n\r;|&`<>]|\$\(/.test(installCmd)) {
		errors.push("Install command must be a single command — no shell chaining, pipes, or substitution.");
	}

	if (authorName.length === 0) errors.push("Author name is required.");
	else if (authorName.length > 80) errors.push("Author name must be 80 characters or fewer.");

	if (normalizeAuthorGithub(input.authorGithub) === undefined) {
		errors.push("Author GitHub must be a username or https://github.com/<username> URL.");
	}

	if (version.length > 0 && !VERSION.test(version)) {
		errors.push('Version must look like "0.1.0" (or be left blank).');
	}

	return errors;
}

/**
 * Build the exact directory entry, README row, and GitHub links for a valid
 * submission. Honest about verification: the maintainer checks the manifest,
 * so verified_source says exactly that instead of claiming a check happened.
 */
export function buildSubmission(
	input: SubmissionInput,
	categories: readonly string[],
	existingIds?: ReadonlySet<string>,
): SubmissionResult {
	const errors = validateSubmission(input, categories, existingIds);
	if (errors.length > 0) return { ok: false, errors };

	const name = clean(input.name);
	const id = input.id.trim();
	const description = clean(input.description);
	const repoUrl = input.repoUrl.trim().replace(/\/+$/, "");
	const installCmd = clean(input.installCmd);
	const authorName = clean(input.authorName);
	const authorGithub = normalizeAuthorGithub(input.authorGithub) ?? "";
	const version = (input.version ?? "").trim();

	const entry: DirectoryEntry = {
		id,
		name,
		scope: "pi-roam",
		category: input.category,
		description,
		repo_url: repoUrl,
		demo_url: null,
		install_cmd: installCmd,
		author_name: authorName,
		author_github: authorGithub,
		verified_source: `Submitted by the author via Marketplace; maintainer to verify the plugin.json manifest in ${repoUrl}`,
		notes:
			version.length > 0
				? `v${version}. Submitted via Marketplace; maintainer to verify.`
				: "Submitted via Marketplace; maintainer to verify the manifest and version.",
	};

	const jsonText = JSON.stringify(entry, null, 2);
	const versionText = version.length > 0 ? `   v${version}` : "";
	const readmeRow =
		`| **[${escapeCell(name)}](${repoUrl})** \`${id}\`${versionText} | ${escapeCell(description)} | ` +
		`[${escapeCell(authorName)}](${authorGithub}) | \`${installCmd}\` | [GitHub](${repoUrl}) |`;

	const issueTitle = `Add plugin: ${name} (${id})`;
	const issueBody = [
		`Please add **${name}** (\`${id}\`) to the directory, category **${input.category}**.`,
		"",
		"Entry for `data/plugins.json`:",
		"",
		"```json",
		jsonText,
		"```",
		"",
		"Row for the category table in `README.md` (alphabetical by name):",
		"",
		"```markdown",
		readmeRow,
		"```",
		"",
		"Generated with the Marketplace plugin's Publish form; the manifest still needs maintainer verification.",
	].join("\n");
	const issueUrl =
		`https://github.com/${DIRECTORY_REPO}/issues/new` +
		`?title=${encodeURIComponent(issueTitle)}&body=${encodeURIComponent(issueBody)}`;

	return {
		ok: true,
		submission: {
			entry,
			jsonText,
			readmeRow,
			issueUrl,
			editJsonUrl: `https://github.com/${DIRECTORY_REPO}/edit/main/data/plugins.json`,
			editReadmeUrl: `https://github.com/${DIRECTORY_REPO}/edit/main/README.md`,
		},
	};
}

// ---------------------------------------------------------------------------
// Install profiles: export the installed set, import it elsewhere
// ---------------------------------------------------------------------------

export interface ProfileEntry {
	readonly id: string;
	readonly source?: string;
	readonly version?: string;
}

export interface InstallProfile {
	readonly format: typeof PROFILE_FORMAT;
	readonly version: typeof PROFILE_VERSION;
	readonly exportedAt: string;
	readonly plugins: readonly ProfileEntry[];
}

/** The slice of a catalog plugin a profile needs; matches CatalogPlugin. */
export interface ProfileSourcePlugin {
	readonly id: string;
	readonly installed: boolean;
	readonly installedSource?: string;
	readonly installedVersion?: string;
}

/** Export the installed catalog plugins as a profile (IDs, sources, known versions). */
export function buildProfile(plugins: readonly ProfileSourcePlugin[], exportedAt: Date = new Date()): InstallProfile {
	const entries: ProfileEntry[] = [];
	const seen = new Set<string>();
	for (const plugin of plugins) {
		if (!plugin.installed || seen.has(plugin.id)) continue;
		seen.add(plugin.id);
		entries.push({
			id: plugin.id,
			...(plugin.installedSource !== undefined ? { source: plugin.installedSource } : {}),
			...(plugin.installedVersion !== undefined ? { version: plugin.installedVersion } : {}),
		});
	}
	entries.sort((a, b) => a.id.localeCompare(b.id));
	return { format: PROFILE_FORMAT, version: PROFILE_VERSION, exportedAt: exportedAt.toISOString(), plugins: entries };
}

export function profileToText(profile: InstallProfile): string {
	return `${JSON.stringify(profile, null, 2)}\n`;
}

export type ProfileParseResult =
	| { readonly ok: true; readonly profile: InstallProfile }
	| { readonly ok: false; readonly error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cappedString(value: unknown, max: number): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

/**
 * Parse an imported profile defensively: size and entry caps, whitelisted
 * fields copied into fresh objects (so `__proto__` keys in the file are inert
 * and never reach a prototype), duplicates dropped. Anything else in the
 * file — install commands included — is discarded here and never used.
 */
export function parseProfile(text: string): ProfileParseResult {
	if (text.length > MAX_PROFILE_CHARS) {
		return { ok: false, error: `Profile is too large (over ${Math.floor(MAX_PROFILE_CHARS / 1024)} KB).` };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { ok: false, error: "That is not valid JSON." };
	}

	const list: unknown = Array.isArray(raw) ? raw : isRecord(raw) ? raw.plugins : undefined;
	if (!Array.isArray(list)) {
		return { ok: false, error: 'Expected a Marketplace profile: an object with a "plugins" list.' };
	}
	if (isRecord(raw) && raw.format !== undefined && raw.format !== PROFILE_FORMAT) {
		return { ok: false, error: "That file is not a Marketplace install profile." };
	}
	if (isRecord(raw) && raw.version !== undefined && raw.version !== PROFILE_VERSION) {
		return { ok: false, error: "That profile was made by a newer Marketplace; update Marketplace to import it." };
	}
	if (list.length > MAX_PROFILE_ENTRIES) {
		return { ok: false, error: `Profile lists too many plugins (over ${MAX_PROFILE_ENTRIES}).` };
	}

	const entries: ProfileEntry[] = [];
	const seen = new Set<string>();
	for (const item of list) {
		if (!isRecord(item)) return { ok: false, error: "Every profile entry must be an object with an id." };
		const id = item.id;
		if (typeof id !== "string" || id.length > 64 || !CATALOG_ID.test(id)) {
			return { ok: false, error: `Profile entry has a malformed plugin id: ${JSON.stringify(id)?.slice(0, 80)}` };
		}
		if (seen.has(id)) continue;
		seen.add(id);
		const source = cappedString(item.source, 500);
		const version = cappedString(item.version, 64);
		entries.push({
			id,
			...(source !== undefined ? { source } : {}),
			...(version !== undefined ? { version } : {}),
		});
	}

	const exportedAt = isRecord(raw) ? cappedString(raw.exportedAt, 64) : undefined;
	return {
		ok: true,
		profile: {
			format: PROFILE_FORMAT,
			version: PROFILE_VERSION,
			exportedAt: exportedAt ?? "",
			plugins: entries,
		},
	};
}

export interface ImportPlan<T extends ProfileSourcePlugin> {
	/** Catalog plugins to install — always the catalog's own objects. */
	readonly toInstall: readonly T[];
	readonly alreadyInstalled: readonly T[];
	/** Profile IDs the catalog does not know; never installed. */
	readonly unknownIds: readonly string[];
}

/**
 * Diff an imported profile against the catalog. Only catalog-known IDs can
 * land in toInstall, as the catalog objects themselves, so installing a plan
 * uses the catalog's repoUrl/installCmd regardless of what the file claimed.
 */
export function planImport<T extends ProfileSourcePlugin>(
	profile: InstallProfile,
	catalog: readonly T[],
): ImportPlan<T> {
	const byId = new Map<string, T>();
	for (const plugin of catalog) {
		if (!byId.has(plugin.id)) byId.set(plugin.id, plugin);
	}
	const toInstall: T[] = [];
	const alreadyInstalled: T[] = [];
	const unknownIds: string[] = [];
	for (const entry of profile.plugins) {
		const plugin = byId.get(entry.id);
		if (plugin === undefined) unknownIds.push(entry.id);
		else if (plugin.installed) alreadyInstalled.push(plugin);
		else toInstall.push(plugin);
	}
	return { toInstall, alreadyInstalled, unknownIds };
}
