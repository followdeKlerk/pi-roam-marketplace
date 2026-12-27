// Catalog fetcher (with disk cache + 12h auto-refresh) and safe `pi-roam plugin` installer.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { type CatalogPlugin, compareVersions, type InstallResult, type RemoveResult } from "./contract.ts";
import { PREVIEW_ROUTE } from "./plugin.ts";
import {
	type FetchFn,
	isProxyablePreviewUrl,
	parseRepoUrl,
	ReadmeBatchState,
	type ReadmeOutcome,
	resolvePreviewImage,
} from "./preview-images.ts";

export { compareVersions };

const execFileAsync = promisify(execFile);

const EXEC_TIMEOUT_MS = 120_000;
const EXEC_MAX_BUFFER = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
export const CATALOG_MAX_BYTES = 8 * 1024 * 1024;
export const CATALOG_MAX_ENTRIES = 10_000;
const CATALOG_MAX_ID_LENGTH = 200;
const CATALOG_MAX_SHORT_FIELD = 200;
const CATALOG_MAX_URL_FIELD = 1_000;
const CATALOG_MAX_TEXT_FIELD = 2_000;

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

/** One plugin's cached preview-image resolution. No `url` = definitively no suitable image. */
export interface PreviewRecord {
	readonly url?: string;
	readonly checkedAt: number;
	/** The repo_url this resolution was made for; a changed repo re-resolves. */
	readonly repoUrl: string;
	/** Transient failure (offline, 5xx): retry after the short TTL instead of the long one. */
	readonly transient?: boolean;
	/** Optional server-directed backoff deadline (ms since epoch), e.g. from Retry-After. */
	readonly retryAfter?: number;
}

interface DiskCache {
	readonly schema?: number;
	readonly url: string;
	readonly fetchedAt: number;
	readonly entries: readonly ParsedCatalogEntry[];
	/** Plugin ID -> when it first appeared in the catalog (ms). 0 = baseline, never badged as new. */
	readonly seen?: Readonly<Record<string, number>>;
	/** Plugin ID -> cached preview-image resolution (schema 5). */
	readonly previews?: Readonly<Record<string, PreviewRecord>>;
	/** True once legacy pre-guard flood cohorts have been migrated off this cache. */
	readonly deflooded?: boolean;
}

const CACHE_SCHEMA = 5;
/** A resolved preview is trusted for 30 days before a background re-check. */
export const PREVIEW_POSITIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** "No suitable image" is trusted for 7 days, so broken repos are not refetched every load. */
export const PREVIEW_NEGATIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Transient failures retry after an hour. */
export const PREVIEW_TRANSIENT_TTL_MS = 60 * 60 * 1000;
/** Upper bound for honoring server Retry-After backoff headers (24 hours). */
export const PREVIEW_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
/** Parallel README fetches while resolving previews in the background. */
const PREVIEW_CONCURRENCY = 6;
const PREVIEW_FETCH_TIMEOUT_MS = 10_000;
const PREVIEW_MAX_BYTES = 4 * 1024 * 1024;
const PREVIEW_BYTES_CACHE_ENTRIES = 256;
const PREVIEW_BYTES_CACHE_MAX = 64 * 1024 * 1024;
/** A failed preview fetch is not retried for 10 minutes. */
const PREVIEW_FAILURE_TTL_MS = 10 * 60 * 1000;

/** Read a response body up to `maxBytes`, or undefined when it is larger. */
async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | undefined> {
	if (response.body === null) {
		const buffer = new Uint8Array(await response.arrayBuffer());
		return buffer.byteLength <= maxBytes ? buffer : undefined;
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

/** Image MIME type from magic bytes (the header alone is not trusted), or undefined. SVG is refused. */
function sniffImageMime(bytes: Uint8Array): string | undefined {
	const starts = (...prefix: number[]) => prefix.every((b, i) => bytes[i] === b);
	if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
	if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
	if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
	if (
		starts(0x52, 0x49, 0x46, 0x46) &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	)
		return "image/webp";
	if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return "image/avif";
	return undefined;
}

/** True when a cached preview record is still fresh enough to keep without refetching. */
export function previewRecordFresh(record: PreviewRecord | undefined, repoUrl: string, now: number): boolean {
	if (record === undefined || record.repoUrl !== repoUrl) return false;
	if (record.checkedAt > now) return false;
	if (record.transient === true && record.retryAfter !== undefined) {
		return now < record.retryAfter;
	}
	const ttl =
		record.transient === true
			? PREVIEW_TRANSIENT_TTL_MS
			: record.url !== undefined
				? PREVIEW_POSITIVE_TTL_MS
				: PREVIEW_NEGATIVE_TTL_MS;
	return now - record.checkedAt < ttl;
}

/** Keep only well-formed preview records from an untrusted cache file. */
function sanitizePreviews(raw: unknown): Record<string, PreviewRecord> {
	const previews: Record<string, PreviewRecord> = Object.create(null) as Record<string, PreviewRecord>;
	if (raw === null || typeof raw !== "object") return previews;
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (value === null || typeof value !== "object") continue;
		const record = value as Partial<PreviewRecord>;
		if (typeof record.repoUrl !== "string") continue;
		if (typeof record.checkedAt !== "number" || !Number.isFinite(record.checkedAt) || record.checkedAt < 0) continue;
		let url: string | undefined;
		if (record.url !== undefined) {
			if (typeof record.url !== "string") continue;
			try {
				const parsed = new URL(record.url);
				if (parsed.protocol !== "https:") continue;
				url = parsed.toString();
			} catch {
				continue;
			}
		}
		let retryAfter: number | undefined;
		if (record.transient === true && record.retryAfter !== undefined) {
			if (
				typeof record.retryAfter === "number" &&
				Number.isFinite(record.retryAfter) &&
				record.retryAfter >= record.checkedAt
			) {
				retryAfter = Math.min(record.retryAfter, record.checkedAt + PREVIEW_MAX_BACKOFF_MS);
			}
		}
		previews[id] = {
			...(url !== undefined ? { url } : {}),
			checkedAt: record.checkedAt,
			repoUrl: record.repoUrl,
			...(record.transient === true ? { transient: true } : {}),
			...(retryAfter !== undefined ? { retryAfter } : {}),
		};
	}
	return previews;
}

/** How long a plugin keeps its "New" badge after first appearing in the catalog. */
export const NEW_BADGE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * A bulk directory import (the directory added 417 plugins in one commit on
 * 2026-12-26) must not badge half the store "New". When more than this many
 * plugins — and more than this fraction of the catalog — appear in a single
 * merge, they baseline silently instead of badging.
 */
export const NEW_BADGE_FLOOD_MIN = 50;
export const NEW_BADGE_FLOOD_FRACTION = 0.1;

function isBadgeFlood(count: number, total: number): boolean {
	return count > NEW_BADGE_FLOOD_MIN && count > total * NEW_BADGE_FLOOD_FRACTION;
}

/**
 * Clear an already-stamped badge flood: a cohort of plugins sharing one
 * first-seen stamp (one merge stamped them all) that is flood-sized and still
 * inside the badge window baselines to 0. Small cohorts and genuinely
 * staggered arrivals keep their badges. Returns the input unchanged (same
 * reference) when there is nothing to clear.
 */
export function defloodSeen(
	seen: Readonly<Record<string, number>>,
	total: number,
	now: number,
): Readonly<Record<string, number>> {
	const cohorts = new Map<number, number>();
	for (const stamp of Object.values(seen)) {
		if (isNewArrival(stamp, now)) cohorts.set(stamp, (cohorts.get(stamp) ?? 0) + 1);
	}
	const flooded = new Set([...cohorts].filter(([, count]) => isBadgeFlood(count, total)).map(([stamp]) => stamp));
	if (flooded.size === 0) return seen;
	const out: Record<string, number> = Object.create(null) as Record<string, number>;
	for (const [id, stamp] of Object.entries(seen)) out[id] = flooded.has(stamp) ? 0 : stamp;
	return out;
}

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
	// A bulk import baselines silently; only ordinary arrivals badge.
	const unseen = new Set<string>();
	if (prior !== undefined) {
		for (const entry of entries) if (!Object.hasOwn(prior, entry.id)) unseen.add(entry.id);
	}
	const unseenStamp = isBadgeFlood(unseen.size, entries.length) ? 0 : now;
	// Null-prototype so an ID like "__proto__" is stored as data, not as a prototype.
	const seen: Record<string, number> = Object.create(null) as Record<string, number>;
	for (const entry of entries) {
		if (prior === undefined) seen[entry.id] = 0;
		else if (Object.hasOwn(prior, entry.id)) seen[entry.id] = Math.min(prior[entry.id] ?? 0, now);
		else seen[entry.id] = unseenStamp;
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

function cleanField(value: unknown, maxLength: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (trimmed === "") return undefined;
	return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/** Parse raw `data/plugins.json` array into normalized entries, skipping malformed rows and bounding fields. */
export function parseCatalog(raw: unknown): ParsedCatalogEntry[] {
	const list = Array.isArray(raw) ? raw : [];
	const out: ParsedCatalogEntry[] = [];
	const seen = new Set<string>();
	for (const item of list) {
		if (out.length >= CATALOG_MAX_ENTRIES) break;
		if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
		const row = item as Record<string, unknown>;
		const id = typeof row.id === "string" ? row.id.trim() : "";
		if (!id || id.length > CATALOG_MAX_ID_LENGTH) continue;
		const name = cleanField(row.name, CATALOG_MAX_SHORT_FIELD);
		if (!name) continue;
		// Never shorten an install target into a different source.
		if (
			[row.repo_url, row.install_cmd].some(
				(value) => value != null && (typeof value !== "string" || value.trim().length > CATALOG_MAX_URL_FIELD),
			)
		)
			continue;
		if (seen.has(id)) continue;
		seen.add(id);
		const description = cleanField(row.description, CATALOG_MAX_TEXT_FIELD) ?? "";
		const authorGithub = cleanField(row.author_github, CATALOG_MAX_URL_FIELD);
		const notes = cleanField(row.notes, CATALOG_MAX_TEXT_FIELD);
		const verifiedSource = cleanField(row.verified_source, CATALOG_MAX_URL_FIELD);
		const version = notes === undefined ? undefined : versionFromNotes(notes);
		const checkedAt = checkedAtFrom(verifiedSource);
		const requirements = requirementsFrom(description || undefined, notes);
		out.push({
			id,
			name,
			category: cleanField(row.category, CATALOG_MAX_SHORT_FIELD) ?? "Other",
			description,
			repoUrl: cleanField(row.repo_url, CATALOG_MAX_URL_FIELD) ?? "",
			installCmd: cleanField(row.install_cmd, CATALOG_MAX_URL_FIELD) ?? "",
			authorName: cleanField(row.author_name, CATALOG_MAX_SHORT_FIELD) ?? "Unknown",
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
	readonly #fetchFn: FetchFn;
	readonly #backgroundPreviews: boolean;
	#memoryCache: DiskCache | undefined;
	#previewRun: Promise<void> | undefined;
	#previewBackoffUntil = 0;
	readonly #previewBytes = new Map<
		string,
		{ readonly url: string; readonly at: number; readonly bytes?: Uint8Array; readonly mime?: string }
	>();

	constructor(options?: {
		readonly piRoamBin?: string;
		readonly cachePath?: string;
		readonly clonesDir?: string;
		readonly fetchFn?: FetchFn;
		readonly backgroundPreviews?: boolean;
	}) {
		this.piRoamBin = options?.piRoamBin ?? resolvePiRoamBin();
		this.cachePath = options?.cachePath ?? defaultCachePath();
		this.clonesDir = options?.clonesDir ?? defaultClonesDir();
		this.#fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
		this.#backgroundPreviews = options?.backgroundPreviews ?? true;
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
				(parsed.schema === 3 || parsed.schema === 4 || parsed.schema === CACHE_SCHEMA) &&
				parsed.url === url &&
				typeof parsed.fetchedAt === "number" &&
				Array.isArray(parsed.entries) &&
				parsed.entries.length > 0
			) {
				const entries = parsed.entries as ParsedCatalogEntry[];
				const seen: Record<string, number> = Object.create(null) as Record<string, number>;
				if (parsed.schema >= 4 && parsed.seen !== null && typeof parsed.seen === "object") {
					for (const [id, stamp] of Object.entries(parsed.seen)) {
						if (typeof stamp === "number" && Number.isFinite(stamp) && stamp >= 0) seen[id] = stamp;
					}
				} else {
					Object.assign(seen, mergeSeen(undefined, entries, parsed.fetchedAt));
				}
				// Schema 5 adds preview records; older caches migrate with an empty map,
				// keeping the seen-map (and its New badges) exactly as it was. Legacy
				// pre-guard flood cohorts are cleared once on disk migration so later
				// catalog shrinks cannot erase valid badges.
				const previews =
					parsed.schema === CACHE_SCHEMA ? sanitizePreviews(parsed.previews) : sanitizePreviews(undefined);
				const needsDefloodMigration = parsed.deflooded !== true;
				const deflooded = needsDefloodMigration ? defloodSeen(seen, entries.length, Date.now()) : seen;
				this.#memoryCache = {
					schema: CACHE_SCHEMA,
					url: parsed.url,
					fetchedAt: parsed.fetchedAt,
					entries,
					seen: deflooded,
					previews,
					deflooded: true,
				};
				if (parsed.schema !== CACHE_SCHEMA || needsDefloodMigration) {
					await this.saveDiskCache(this.#memoryCache);
				}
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
		readonly previews: Readonly<Record<string, PreviewRecord>>;
	}> {
		const ttlMs = Math.max(1, refreshHours) * 60 * 60 * 1000;
		const cached = await this.loadDiskCache(url);
		const fromCache = (cache: DiskCache) => ({
			fetchedAt: cache.fetchedAt,
			entries: cache.entries,
			seen: cache.seen ?? {},
			previews: cache.previews ?? {},
		});
		if (!force && cached && Date.now() - cached.fetchedAt < ttlMs) {
			this.#kickPreviewResolution(url, cached.entries);
			return fromCache(cached);
		}

		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener("abort", onAbort, { once: true });

		try {
			const response = await this.#fetchFn(url, {
				headers: { Accept: "application/json" },
				signal: controller.signal,
			});
			if (!response.ok) {
				throw new Error(`HTTP ${response.status} fetching plugin directory`);
			}
			const bytes = await readCapped(response, CATALOG_MAX_BYTES);
			if (bytes === undefined) {
				throw new Error(`Plugin directory exceeded ${CATALOG_MAX_BYTES} byte limit`);
			}
			const json = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
			const entries = parseCatalog(json);
			if (entries.length === 0) {
				if (cached !== undefined && cached.entries.length > 0) {
					// A broken/empty directory response must not blank a working catalog.
					this.#kickPreviewResolution(url, cached.entries);
					return fromCache(cached);
				}
				// Avoid caching an empty initial baseline so the next load retries fresh
				// and does not badge the first real catalog as all-new.
				return { fetchedAt: Date.now(), entries: [], seen: {}, previews: {} };
			}
			const now = Date.now();
			const seen = mergeSeen(cached?.seen, entries, now);
			// Keep preview records for plugins still in the catalog with the same repo;
			// anything else re-resolves in the background.
			const previews: Record<string, PreviewRecord> = Object.create(null) as Record<string, PreviewRecord>;
			for (const entry of entries) {
				const record = cached?.previews?.[entry.id];
				if (record !== undefined && record.repoUrl === entry.repoUrl) previews[entry.id] = record;
			}
			const next: DiskCache = {
				schema: CACHE_SCHEMA,
				url,
				fetchedAt: now,
				entries,
				seen,
				previews,
				deflooded: true,
			};
			await this.saveDiskCache(next);
			this.#kickPreviewResolution(url, entries);
			return { fetchedAt: next.fetchedAt, entries: next.entries, seen, previews };
		} catch (error) {
			if (!force && cached) {
				this.#kickPreviewResolution(url, cached.entries);
				return fromCache(cached);
			}
			throw error;
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", onAbort);
		}
	}

	/** Start background preview resolution if enabled and not already running. Never blocks the catalog. */
	#kickPreviewResolution(url: string, entries: readonly ParsedCatalogEntry[]): void {
		if (!this.#backgroundPreviews || this.#previewRun !== undefined) return;
		this.#previewRun = this.resolveMissingPreviews(url, entries)
			.then(() => undefined)
			.catch(() => undefined)
			.finally(() => {
				this.#previewRun = undefined;
			});
	}

	/**
	 * Resolve preview images for entries without a fresh cached record, with bounded
	 * concurrency, and persist the results. Images appear on the next catalog load.
	 * Returns how many records were written. Stops early if GitHub rate-limits us.
	 */
	async resolveMissingPreviews(
		url: string,
		entries: readonly ParsedCatalogEntry[],
		now: number = Date.now(),
	): Promise<number> {
		if (now < this.#previewBackoffUntil) return 0;
		const cached = await this.loadDiskCache(url);
		const existing = cached?.previews ?? {};
		const pending = entries.filter(
			(entry) =>
				parseRepoUrl(entry.repoUrl) !== undefined && !previewRecordFresh(existing[entry.id], entry.repoUrl, now),
		);
		if (pending.length === 0) return 0;

		const readmeCache = new Map<string, Promise<ReadmeOutcome>>();
		const batch = new ReadmeBatchState();
		const resolved: Record<string, PreviewRecord> = Object.create(null) as Record<string, PreviewRecord>;
		const backoffDeadline = (retryAfterMs: number | undefined): number | undefined => {
			if (retryAfterMs === undefined || retryAfterMs <= 0) return undefined;
			return now + Math.min(retryAfterMs, PREVIEW_MAX_BACKOFF_MS);
		};
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (!batch.stopped && cursor < pending.length) {
				const entry = pending[cursor++];
				if (entry === undefined) break;
				const result = await resolvePreviewImage(entry.repoUrl, this.#fetchFn, readmeCache, batch, now);
				if (result.rateLimited === true || result.backedOff === true) {
					break;
				}

				resolved[entry.id] = {
					...(result.url !== undefined ? { url: result.url } : {}),
					checkedAt: now,
					repoUrl: entry.repoUrl,
					...(result.definitive ? {} : { transient: true }),
				};
			}
		};
		await Promise.all(Array.from({ length: Math.min(PREVIEW_CONCURRENCY, pending.length) }, () => worker()));
		if (batch.stopped) {
			const retryAfter = backoffDeadline(batch.retryAfterMs);
			const backoffUntil = retryAfter ?? now + PREVIEW_TRANSIENT_TTL_MS;
			this.#previewBackoffUntil = Math.max(this.#previewBackoffUntil, backoffUntil);
			// Back off remaining entries instead of re-bursting on the next catalog load.
			for (const entry of pending) {
				const currentRecord = resolved[entry.id];
				if (currentRecord && !currentRecord.transient) continue;
				resolved[entry.id] = { checkedAt: now, repoUrl: entry.repoUrl, transient: true, retryAfter: backoffUntil };
			}
		}
		const written = Object.keys(resolved).length;
		if (written === 0) return 0;

		// Merge into the current cache state, not the snapshot we started from, so a catalog
		// refresh that landed meanwhile keeps its entries and seen-map.
		const current = this.#memoryCache;
		if (current === undefined || current.url !== url) return 0;
		const currentIds = new Set(current.entries.map((e) => e.id));
		const previews: Record<string, PreviewRecord> = Object.create(null) as Record<string, PreviewRecord>;
		Object.assign(previews, current.previews ?? {});
		for (const [id, record] of Object.entries(resolved)) {
			if (currentIds.has(id)) previews[id] = record;
		}
		await this.saveDiskCache({ ...current, schema: CACHE_SCHEMA, previews });
		return written;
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
		const [{ fetchedAt, entries, seen, previews }, installedMap, installedVersions] = await Promise.all([
			this.getCatalogEntries(url, refreshHours, force, signal),
			this.listInstalledMap(signal),
			this.listInstalledVersions(signal),
		]);
		const plugins: CatalogPlugin[] = entries.map((entry) => {
			const installedSource = installedMap.get(entry.id);
			const installedVersion = installedVersions.get(entry.id);
			const preview = previews[entry.id];
			// The page's CSP blocks external images, so cards load previews from our own route.
			const previewUrl =
				preview?.url !== undefined && preview.repoUrl === entry.repoUrl && isProxyablePreviewUrl(preview.url)
					? `${PREVIEW_ROUTE}/${encodeURIComponent(entry.id)}`
					: undefined;
			return {
				...entry,
				isNew: isNewArrival(seen[entry.id], Date.now()),
				installed: installedSource !== undefined,
				...(installedSource !== undefined ? { installedSource } : {}),
				...(installedVersion !== undefined ? { installedVersion } : {}),
				...(previewUrl !== undefined ? { previewUrl } : {}),
			};
		});
		return { fetchedAt, plugins };
	}

	/**
	 * Preview image bytes for one plugin, for the same-origin preview route. Only URLs the
	 * background resolver cached for a catalog plugin are fetched, only from GitHub hosts,
	 * with size/type checks; anything else answers undefined (the card shows its fallback).
	 */
	async getPreviewImage(pluginId: string): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | undefined> {
		const cached = this.#memoryCache;
		const record = cached?.previews?.[pluginId];
		const entry = cached?.entries.find((e) => e.id === pluginId);
		if (record?.url === undefined || entry === undefined || record.repoUrl !== entry.repoUrl) return undefined;
		if (!isProxyablePreviewUrl(record.url)) return undefined;

		const hit = this.#previewBytes.get(pluginId);
		if (hit !== undefined && hit.url === record.url) {
			if (hit.bytes === undefined && Date.now() - hit.at < PREVIEW_FAILURE_TTL_MS) return undefined;
			if (hit.bytes !== undefined && hit.mime !== undefined) return { bytes: hit.bytes, mime: hit.mime };
		}

		const fail = (): undefined => {
			this.#rememberPreview(pluginId, { url: record.url ?? "", at: Date.now() });
			return undefined;
		};
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), PREVIEW_FETCH_TIMEOUT_MS);
		try {
			const response = await this.#fetchFn(record.url, { signal: controller.signal, redirect: "follow" });
			if (!response.ok) return fail();
			// Redirects must stay on the allowlisted GitHub hosts too.
			if (response.url !== "" && !isProxyablePreviewUrl(response.url)) return fail();
			const contentType = response.headers.get("content-type") ?? "";
			if (!contentType.startsWith("image/") || contentType.includes("svg")) return fail();
			const bytes = await readCapped(response, PREVIEW_MAX_BYTES);
			if (bytes === undefined) return fail();
			const mime = sniffImageMime(bytes);
			if (mime === undefined) return fail();
			this.#rememberPreview(pluginId, { url: record.url, at: Date.now(), bytes, mime });
			return { bytes, mime };
		} catch {
			return fail();
		} finally {
			clearTimeout(timeout);
		}
	}

	#rememberPreview(
		pluginId: string,
		value: { readonly url: string; readonly at: number; readonly bytes?: Uint8Array; readonly mime?: string },
	): void {
		this.#previewBytes.delete(pluginId);
		this.#previewBytes.set(pluginId, value);
		let totalBytes = 0;
		for (const cached of this.#previewBytes.values()) totalBytes += cached.bytes?.byteLength ?? 0;
		while (this.#previewBytes.size > PREVIEW_BYTES_CACHE_ENTRIES || totalBytes > PREVIEW_BYTES_CACHE_MAX) {
			const oldest = this.#previewBytes.keys().next().value;
			if (oldest === undefined) break;
			totalBytes -= this.#previewBytes.get(oldest)?.bytes?.byteLength ?? 0;
			this.#previewBytes.delete(oldest);
		}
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
