// Catalog fetcher (with disk cache + 12h auto-refresh) and safe `pi-roam plugin` installer.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { type CatalogPlugin, compareVersions, type InstallResult, type RemoveResult } from "./contract.ts";

export { compareVersions };

const execFileAsync = promisify(execFile);

const EXEC_TIMEOUT_MS = 120_000;
const EXEC_MAX_BUFFER = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

export interface RawCatalogEntry {
	readonly id?: string;
	readonly name?: string;
	readonly scope?: string;
	readonly category?: string;
	readonly description?: string;
	readonly repo_url?: string;
	readonly install_cmd?: string;
	readonly author_name?: string;
	readonly author_github?: string | null;
	readonly notes?: string | null;
	readonly verified_source?: string | null;
}

export interface ParsedCatalogEntry {
	readonly id: string;
	readonly name: string;
	readonly category: string;
	readonly description: string;
	readonly repoUrl: string;
	readonly installCmd: string;
	readonly authorName: string;
	readonly authorGithub?: string;
	readonly notes?: string;
	readonly version?: string;
	readonly checkedAt?: string;
	readonly requirements?: string;
}

export type InstallSpec =
	| { readonly kind: "direct"; readonly source: string }
	| {
			readonly kind: "monorepo";
			readonly cloneUrl: string;
			readonly dirName: string;
			readonly subpath: string;
	  };

interface DiskCache {
	readonly schema?: number;
	readonly url: string;
	readonly fetchedAt: number;
	readonly entries: readonly ParsedCatalogEntry[];
	/** Plugin ID -> when it first appeared in the catalog (ms). 0 = baseline, never badged as new. */
	readonly seen?: Readonly<Record<string, number>>;
}

/** How long a plugin keeps its "New" badge after first appearing in the catalog. */
export const NEW_BADGE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Merge a freshly fetched catalog into the seen-map.
 * No prior snapshot (first run, or a different catalog URL) baselines everything at 0,
 * so nothing is badged. IDs absent from the prior snapshot are stamped `now`.
 * IDs no longer in the catalog are pruned, so a re-added plugin badges again.
 */
export function mergeSeen(
	prior: Readonly<Record<string, number>> | undefined,
	entries: readonly { readonly id: string }[],
	now: number,
): Record<string, number> {
	// An empty fetch must not wipe history, or the next real fetch would badge everything.
	if (entries.length === 0 && prior !== undefined) return { ...prior };
	// Null-prototype so an ID like "__proto__" is stored as data, not as a prototype.
	const seen: Record<string, number> = Object.create(null) as Record<string, number>;
	for (const entry of entries) {
		if (prior === undefined) seen[entry.id] = 0;
		else if (entry.id in prior) seen[entry.id] = Math.min(prior[entry.id] ?? 0, now);
		else seen[entry.id] = now;
	}
	return seen;
}

/** True when a plugin first appeared within the badge window. Baseline (0) and future stamps are not new. */
export function isNewArrival(firstSeen: number | undefined, now: number): boolean {
	return firstSeen !== undefined && firstSeen > 0 && firstSeen <= now && now - firstSeen <= NEW_BADGE_WINDOW_MS;
}

interface RawPluginSource {
	readonly source?: string;
	readonly plugins?: readonly string[];
}

/** The directory carries a plugin's version at the head of its notes ("v0.5.0. ..."); pull it out, else undefined. */
export function versionFromNotes(notes: string): string | undefined {
	const match = /^v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(notes.trim());
	return match?.[1];
}

/** The directory's verification date ("...; checked 2026-12-23"), as an ISO date, else undefined. */
export function checkedAtFrom(verifiedSource: string | undefined): string | undefined {
	if (verifiedSource === undefined) return undefined;
	const match = /checked (\d{4}-\d{2}-\d{2})/.exec(verifiedSource);
	return match?.[1];
}

/** A "Requires ..." sentence from the description or notes, so caveats are visible before installing. */
export function requirementsFrom(description: string | undefined, notes: string | undefined): string | undefined {
	for (const text of [description, notes]) {
		if (text === undefined) continue;
		const match = /\bRequires .+?(?:\.(?=\s|$)|$)/.exec(text);
		if (match) return match[0];
	}
	return undefined;
}

/** Parse raw `data/plugins.json` array into normalized entries. */
export function parseCatalog(raw: unknown): ParsedCatalogEntry[] {
	const list = Array.isArray(raw) ? (raw as readonly RawCatalogEntry[]) : [];
	const out: ParsedCatalogEntry[] = [];
	const seen = new Set<string>();
	for (const item of list) {
		const id = item.id?.trim();
		const name = item.name?.trim();
		if (!id || !name) continue;
		if (seen.has(id)) continue;
		seen.add(id);
		const authorGithub = item.author_github?.trim() || undefined;
		const notes = item.notes?.trim() || undefined;
		const version = notes === undefined ? undefined : versionFromNotes(notes);
		const checkedAt = checkedAtFrom(item.verified_source ?? undefined);
		const requirements = requirementsFrom(item.description, notes);
		out.push({
			id,
			name,
			category: item.category?.trim() || "Other",
			description: item.description?.trim() || "",
			repoUrl: item.repo_url?.trim() || "",
			installCmd: item.install_cmd?.trim() || "",
			authorName: item.author_name?.trim() || "Unknown",
			...(authorGithub !== undefined ? { authorGithub } : {}),
			...(notes !== undefined ? { notes } : {}),
			...(version !== undefined ? { version } : {}),
			...(checkedAt !== undefined ? { checkedAt } : {}),
			...(requirements !== undefined ? { requirements } : {}),
		});
	}
	return out;
}

/**
 * Determine how to install a catalog plugin without shell interpolation:
 * 1. `npm:<pkg>` from `installCmd`
 * 2. Monorepo subdir from `repoUrl` (`/tree/<branch>/<subpath>`) when `installCmd` doesn't specify a root `git:`/`npm:` source
 * 3. Direct `git:...` or `https://github.com/<owner>/<repo>` source
 */
export function resolveInstallSpec(plugin: { readonly repoUrl: string; readonly installCmd: string }): InstallSpec {
	const cmd = plugin.installCmd.trim();
	const repo = plugin.repoUrl.trim();

	// 1. npm package
	const npmMatch = /\bnpm:([^\s"'`#]+)/i.exec(cmd);
	if (npmMatch?.[1]) {
		return { kind: "direct", source: `npm:${npmMatch[1]}` };
	}

	// 2. Explicit git: source in install_cmd
	const gitMatch = /\bgit:([^\s"'`#]+)/i.exec(cmd);
	if (gitMatch?.[1]) {
		return { kind: "direct", source: `git:${gitMatch[1]}` };
	}

	// 3. Monorepo subdir URL: https://github.com/<owner>/<repo>/tree/<branch>/<subpath>
	const treeMatch = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/tree\/[^/\s]+\/(.+?)\/?$/i.exec(repo);
	if (treeMatch?.[1] && treeMatch[2] && treeMatch[3]) {
		const owner = treeMatch[1];
		const repoName = treeMatch[2];
		const subpath = treeMatch[3].replace(/^\/+|\/+$/g, "");
		if (!subpath.includes("..")) {
			return {
				kind: "monorepo",
				cloneUrl: `https://github.com/${owner}/${repoName}.git`,
				dirName: `${owner}__${repoName}`.replace(/[^a-zA-Z0-9._-]/g, "_"),
				subpath,
			};
		}
	}

	// 4. Direct https://github.com/<owner>/<repo> in install_cmd or repoUrl
	const urlMatch =
		/(https?:\/\/github\.com\/[^/\s"'`#]+\/[^/\s"'`#]+)/i.exec(cmd) ??
		/(https?:\/\/github\.com\/[^/\s"'`#]+\/[^/\s"'`#]+)/i.exec(repo);
	if (urlMatch?.[1]) {
		return { kind: "direct", source: urlMatch[1].replace(/\/+$/, "") };
	}

	throw new Error(`Could not determine an install source from "${cmd || repo}".`);
}

/** Resolve the `pi-roam` executable path. */
export function resolvePiRoamBin(): string {
	const localBin = path.join(os.homedir(), ".local", "bin", "pi-roam");
	if (existsSync(localBin)) return localBin;
	return "pi-roam";
}

function defaultCachePath(): string {
	const xdgCache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
	return path.join(xdgCache, "pi", "ndk-marketplace", "catalog.json");
}

function defaultClonesDir(): string {
	const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
	return path.join(xdgData, "pi", "marketplace-clones");
}

export class MarketplaceClient {
	readonly piRoamBin: string;
	readonly cachePath: string;
	readonly clonesDir: string;
	#memoryCache: DiskCache | undefined;

	constructor(options?: { readonly piRoamBin?: string; readonly cachePath?: string; readonly clonesDir?: string }) {
		this.piRoamBin = options?.piRoamBin ?? resolvePiRoamBin();
		this.cachePath = options?.cachePath ?? defaultCachePath();
		this.clonesDir = options?.clonesDir ?? defaultClonesDir();
	}

	private childEnv(): NodeJS.ProcessEnv {
		const binDir = path.dirname(process.execPath);
		const localBin = path.join(os.homedir(), ".local", "bin");
		return {
			...process.env,
			PATH: `${binDir}:${localBin}:${process.env.PATH ?? ""}`,
		};
	}

	private async loadDiskCache(url: string): Promise<DiskCache | undefined> {
		if (this.#memoryCache?.url === url) return this.#memoryCache;
		try {
			const raw = await readFile(this.cachePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<DiskCache>;
			if (
				(parsed.schema === 3 || parsed.schema === 4) &&
				parsed.url === url &&
				typeof parsed.fetchedAt === "number" &&
				Array.isArray(parsed.entries)
			) {
				const entries = parsed.entries as ParsedCatalogEntry[];
				const seen: Record<string, number> = Object.create(null) as Record<string, number>;
				if (parsed.schema === 4 && parsed.seen !== null && typeof parsed.seen === "object") {
					for (const [id, stamp] of Object.entries(parsed.seen)) {
						if (typeof stamp === "number" && Number.isFinite(stamp) && stamp >= 0) seen[id] = stamp;
					}
				} else {
					Object.assign(seen, mergeSeen(undefined, entries, parsed.fetchedAt));
				}
				this.#memoryCache = { schema: 4, url: parsed.url, fetchedAt: parsed.fetchedAt, entries, seen };
				if (parsed.schema === 3) await this.saveDiskCache(this.#memoryCache);
				return this.#memoryCache;
			}
		} catch {
			// Cache missing or unreadable; will fetch fresh.
		}
		return undefined;
	}

	private async saveDiskCache(cache: DiskCache): Promise<void> {
		this.#memoryCache = cache;
		try {
			await mkdir(path.dirname(this.cachePath), { recursive: true });
			await writeFile(this.cachePath, JSON.stringify(cache), "utf8");
		} catch {
			// Non-fatal if cache write fails.
		}
	}

	/** Fetch catalog entries, using cached data unless expired (`refreshHours`) or `force` is true. */
	async getCatalogEntries(
		url: string,
		refreshHours: number,
		force = false,
		signal?: AbortSignal,
	): Promise<{
		readonly fetchedAt: number;
		readonly entries: readonly ParsedCatalogEntry[];
		readonly seen: Readonly<Record<string, number>>;
	}> {
		const ttlMs = Math.max(1, refreshHours) * 60 * 60 * 1000;
		const cached = await this.loadDiskCache(url);
		if (!force && cached && Date.now() - cached.fetchedAt < ttlMs) {
			return { fetchedAt: cached.fetchedAt, entries: cached.entries, seen: cached.seen ?? {} };
		}

		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener("abort", onAbort, { once: true });

		try {
			const response = await fetch(url, {
				headers: { Accept: "application/json" },
				signal: controller.signal,
			});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status} fetching plugin directory`);
			}
			const json = (await response.json()) as unknown;
			const entries = parseCatalog(json);
			if (entries.length === 0 && cached !== undefined && cached.entries.length > 0) {
				// A broken/empty directory response must not blank a working catalog.
				return { fetchedAt: cached.fetchedAt, entries: cached.entries, seen: cached.seen ?? {} };
			}
			const now = Date.now();
			const seen = mergeSeen(cached?.seen, entries, now);
			const next: DiskCache = { schema: 4, url, fetchedAt: now, entries, seen };
			await this.saveDiskCache(next);
			return { fetchedAt: next.fetchedAt, entries: next.entries, seen };
		} catch (error) {
			if (!force && cached) {
				return { fetchedAt: cached.fetchedAt, entries: cached.entries, seen: cached.seen ?? {} };
			}
			throw error;
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", onAbort);
		}
	}

	/** Installed plugin versions from `plugin list` text (its JSON form carries no version). */
	async listInstalledVersions(signal?: AbortSignal): Promise<Map<string, string>> {
		const map = new Map<string, string>();
		try {
			const { stdout } = await execFileAsync(this.piRoamBin, ["plugin", "list"], {
				timeout: 20_000,
				maxBuffer: EXEC_MAX_BUFFER,
				signal,
				env: this.childEnv(),
			});
			for (const line of stdout.split("\n")) {
				const match = /^\S+\s+(\S+)\s+.*?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s+\S+)?\s*$/.exec(line.trim());
				if (match?.[1] && match[2]) map.set(match[1], match[2]);
			}
		} catch {
			// Versions are decoration; browsing works without them.
		}
		return map;
	}

	/** Query currently installed plugin sources on this Pi and map plugin ID → source string. */
	async listInstalledMap(signal?: AbortSignal): Promise<Map<string, string>> {
		const map = new Map<string, string>();
		try {
			const { stdout } = await execFileAsync(this.piRoamBin, ["plugin", "sources", "--json"], {
				timeout: 20_000,
				maxBuffer: EXEC_MAX_BUFFER,
				signal,
				env: this.childEnv(),
			});
			const parsed = JSON.parse(stdout.trim() || "{}") as { readonly sources?: readonly RawPluginSource[] };
			for (const src of parsed.sources ?? []) {
				if (!src.source) continue;
				for (const pluginId of src.plugins ?? []) {
					map.set(pluginId, src.source);
				}
			}
		} catch {
			// If CLI query fails, return empty map so browsing still works.
		}
		return map;
	}

	/** Return full catalog annotated with live `installed` status. */
	async listCatalog(
		url: string,
		refreshHours: number,
		force = false,
		signal?: AbortSignal,
	): Promise<{ readonly fetchedAt: number; readonly plugins: CatalogPlugin[] }> {
		const [{ fetchedAt, entries, seen }, installedMap, installedVersions] = await Promise.all([
			this.getCatalogEntries(url, refreshHours, force, signal),
			this.listInstalledMap(signal),
			this.listInstalledVersions(signal),
		]);
		const plugins: CatalogPlugin[] = entries.map((entry) => {
			const installedSource = installedMap.get(entry.id);
			const installedVersion = installedVersions.get(entry.id);
			return {
				...entry,
				isNew: isNewArrival(seen[entry.id], Date.now()),
				installed: installedSource !== undefined,
				...(installedSource !== undefined ? { installedSource } : {}),
				...(installedVersion !== undefined ? { installedVersion } : {}),
			};
		});
		return { fetchedAt, plugins };
	}

	/** Install a catalog plugin (cloning monorepos automatically when needed). */
	async installPlugin(
		plugin: { readonly id: string; readonly repoUrl: string; readonly installCmd: string },
		signal?: AbortSignal,
	): Promise<InstallResult> {
		const spec = resolveInstallSpec(plugin);
		let targetSource: string;

		if (spec.kind === "direct") {
			targetSource = spec.source;
		} else {
			await mkdir(this.clonesDir, { recursive: true });
			const repoDir = path.join(this.clonesDir, spec.dirName);
			if (existsSync(path.join(repoDir, ".git"))) {
				await execFileAsync("git", ["-C", repoDir, "pull", "--ff-only"], {
					timeout: EXEC_TIMEOUT_MS,
					maxBuffer: EXEC_MAX_BUFFER,
					signal,
					env: this.childEnv(),
				});
			} else {
				await execFileAsync("git", ["clone", "--depth", "1", spec.cloneUrl, repoDir], {
					timeout: EXEC_TIMEOUT_MS,
					maxBuffer: EXEC_MAX_BUFFER,
					signal,
					env: this.childEnv(),
				});
			}
			const pluginDir = path.join(repoDir, spec.subpath);
			if (!existsSync(pluginDir)) {
				throw new Error(`Plugin subfolder "${spec.subpath}" not found in cloned repository.`);
			}
			targetSource = pluginDir;
		}

		try {
			const { stdout, stderr } = await execFileAsync(this.piRoamBin, ["plugin", "install", targetSource, "--yes"], {
				timeout: EXEC_TIMEOUT_MS,
				maxBuffer: EXEC_MAX_BUFFER,
				signal,
				env: this.childEnv(),
			});
			return {
				ok: true,
				pluginId: plugin.id,
				source: targetSource,
				output: (stdout || stderr).trim(),
			};
		} catch (error) {
			const err = error as { stderr?: string; stdout?: string; message?: string };
			const detail = (err.stderr || err.stdout || err.message || String(error)).trim().slice(0, 500);
			throw new Error(`Install failed for ${plugin.id}: ${detail}`);
		}
	}

	/** Remove an installed plugin source. */
	async removePlugin(source: string, signal?: AbortSignal): Promise<RemoveResult> {
		const cleaned = source.trim();
		if (!cleaned) throw new Error("Missing plugin source to remove.");
		try {
			const { stdout, stderr } = await execFileAsync(this.piRoamBin, ["plugin", "remove", cleaned], {
				timeout: EXEC_TIMEOUT_MS,
				maxBuffer: EXEC_MAX_BUFFER,
				signal,
				env: this.childEnv(),
			});
			return {
				ok: true,
				source: cleaned,
				output: (stdout || stderr).trim(),
			};
		} catch (error) {
			const err = error as { stderr?: string; stdout?: string; message?: string };
			const detail = (err.stderr || err.stdout || err.message || String(error)).trim().slice(0, 500);
			throw new Error(`Remove failed for ${cleaned}: ${detail}`);
		}
	}

	/** Update an installed plugin source to its latest version. */
	async updatePlugin(source: string, signal?: AbortSignal): Promise<RemoveResult> {
		const cleaned = source.trim();
		if (!cleaned) throw new Error("Missing plugin source to update.");
		try {
			const { stdout, stderr } = await execFileAsync(this.piRoamBin, ["plugin", "update", cleaned], {
				timeout: EXEC_TIMEOUT_MS,
				maxBuffer: EXEC_MAX_BUFFER,
				signal,
				env: this.childEnv(),
			});
			return { ok: true, source: cleaned, output: (stdout || stderr).trim() };
		} catch (error) {
			const err = error as { stderr?: string; stdout?: string; message?: string };
			const detail = (err.stderr || err.stdout || err.message || String(error)).trim().slice(0, 500);
			throw new Error(`Update failed for ${cleaned}: ${detail}`);
		}
	}
}
