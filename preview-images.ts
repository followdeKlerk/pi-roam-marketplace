// Card preview images: resolve the first suitable screenshot from a plugin repo's README.
//
// Safety rules: README fetches go only to raw.githubusercontent.com URLs derived from a
// github.com repo_url in the catalog (never to a catalog-supplied host), redirects must stay
// on that host, response size is capped, and only https image URLs are ever handed to the view.

export interface RepoRef {
	readonly owner: string;
	readonly repo: string;
	readonly branch?: string;
	readonly subpath?: string;
}

const SEGMENT = /^[A-Za-z0-9_.-]+$/;

/**
 * Parse a catalog repo_url into owner/repo[/tree/branch/subpath], or undefined when it is not
 * a plain https://github.com URL we can safely derive raw README URLs from.
 */
export function parseRepoUrl(repoUrl: string): RepoRef | undefined {
	const match = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/tree\/([^/\s]+)(?:\/(.+?))?)?\/?$/.exec(
		repoUrl.trim(),
	);
	if (!match?.[1] || !match[2]) return undefined;
	const owner = match[1];
	const repo = match[2];
	if (
		!SEGMENT.test(owner) ||
		!SEGMENT.test(repo) ||
		owner === "." ||
		owner === ".." ||
		repo === "." ||
		repo === ".."
	) {
		return undefined;
	}
	const branch = match[3];
	if (branch !== undefined && (!SEGMENT.test(branch) || branch === "." || branch === "..")) return undefined;
	let subpath = match[4]?.replace(/^\/+|\/+$/g, "");
	if (subpath !== undefined) {
		let decoded = subpath;
		try {
			decoded = decodeURIComponent(subpath);
		} catch {
			return undefined;
		}
		const segments = decoded.split("/");
		if (segments.some((s) => s === "" || s === "." || s === ".." || !SEGMENT.test(s))) return undefined;
		subpath = segments.join("/");
	}
	return {
		owner,
		repo,
		...(branch !== undefined ? { branch } : {}),
		...(subpath !== undefined && subpath !== "" ? { subpath } : {}),
	};
}

/** Raw README URLs to try, most specific first: subfolder README before the repo root one. */
export function readmeCandidates(ref: RepoRef): string[] {
	const base = `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}`;
	if (ref.branch !== undefined) {
		const paths = ref.subpath !== undefined ? [`${ref.subpath}/README.md`, "README.md"] : ["README.md"];
		return paths.map((p) => `${base}/${ref.branch}/${p}`);
	}
	return [`${base}/main/README.md`, `${base}/master/README.md`];
}

const BADGE_HOSTS = ["shields.io", "badgen.net", "badge.fury.io", "codecov.io", "coveralls.io"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif"];
/** Extensionless image URLs are only trusted from GitHub's own attachment hosts. */
const EXTENSIONLESS_HOSTS = ["user-images.githubusercontent.com", "raw.githubusercontent.com", "github.com"];

function isSuitableImage(url: URL, alt: string, width: number | undefined, height: number | undefined): boolean {
	if (url.protocol !== "https:") return false;
	const host = url.hostname.toLowerCase();
	const path = url.pathname.toLowerCase();
	const filename = path.split("/").pop() ?? "";
	if (BADGE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return false;
	if (host.includes("badge") || path.includes("/badge") || filename.startsWith("badge")) return false;
	if (/badge|shield/i.test(alt) || filename.includes("shield")) return false;
	// Logos and icons make poor card previews; the generated fallback tile looks better.
	if (/logo|icon/i.test(alt) || /(^|[-_.])(logo|icon)([-_.]|$)/.test(filename)) return false;
	if (width !== undefined && width < 120) return false;
	if (height !== undefined && height < 60) return false;
	// SVGs in READMEs are overwhelmingly badges and logos, not screenshots.
	if (path.endsWith(".svg")) return false;
	if (IMAGE_EXTENSIONS.some((ext) => path.endsWith(ext))) return true;
	const hasExtension = /\.[a-z0-9]{2,5}$/.test(filename);
	return !hasExtension && EXTENSIONLESS_HOSTS.includes(host);
}

function resolveImageUrl(raw: string, readmeUrl: string): URL | undefined {
	const cleaned = raw.replaceAll("&amp;", "&").trim();
	if (cleaned === "") return undefined;
	try {
		if (cleaned.startsWith("//")) return new URL(`https:${cleaned}`);
		if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) return new URL(cleaned);
		// Relative path: resolve against the README's raw URL and keep it inside the same repo,
		// so "../.." tricks cannot point the card at another repository's files.
		const resolved = new URL(cleaned, readmeUrl);
		const readme = new URL(readmeUrl);
		if (resolved.hostname !== "raw.githubusercontent.com") return undefined;
		const repoPrefix = readme.pathname.split("/").slice(0, 3).join("/");
		if (!resolved.pathname.startsWith(`${repoPrefix}/`)) return undefined;
		return resolved;
	} catch {
		return undefined;
	}
}

function attrValue(tag: string, name: string): string | undefined {
	const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
	return match?.[1] ?? match?.[2] ?? match?.[3];
}

function dimension(tag: string, name: string): number | undefined {
	const value = attrValue(tag, name);
	if (value === undefined) return undefined;
	const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(value.trim());
	return match?.[1] === undefined ? undefined : Number.parseFloat(match[1]);
}

/**
 * First suitable preview image in a README, as an https URL, or undefined.
 * Markdown images and HTML <img> tags are scanned in document order; badges, shields,
 * logos/icons, tiny images, and non-https URLs are skipped. Code fences are ignored.
 */
export function extractPreviewImage(markdown: string, readmeUrl: string): string | undefined {
	const text = markdown.replace(/^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)\s*$/gm, "");
	const pattern = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)|<img\b[^>]*>/gi;
	for (const match of text.matchAll(pattern)) {
		const isMarkdown = match[2] !== undefined;
		const raw = isMarkdown ? match[2] : attrValue(match[0], "src");
		if (raw === undefined) continue;
		const alt = isMarkdown ? (match[1] ?? "") : (attrValue(match[0], "alt") ?? "");
		const width = isMarkdown ? undefined : dimension(match[0], "width");
		const height = isMarkdown ? undefined : dimension(match[0], "height");
		const url = resolveImageUrl(raw, readmeUrl);
		if (url !== undefined && isSuitableImage(url, alt, width, height)) return url.toString();
	}
	return undefined;
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const README_FETCH_TIMEOUT_MS = 8_000;
const README_MAX_BYTES = 512 * 1024;
/** Consecutive 503 responses before a README batch stops and backs off. */
export const README_503_STOP_THRESHOLD = 3;

export type ReadmeOutcome =
	| { readonly kind: "ok"; readonly text: string; readonly finalUrl: string }
	| { readonly kind: "missing" }
	| { readonly kind: "unavailable"; readonly retryAfterMs?: number }
	| { readonly kind: "transient" }
	| { readonly kind: "rate-limited"; readonly retryAfterMs?: number };

/** Parse an HTTP Retry-After header (delay-seconds or HTTP-date) into milliseconds, or undefined. */
export function parseRetryAfterMs(header: string | null | undefined, now: number = Date.now()): number | undefined {
	if (!header) return undefined;
	const trimmed = header.trim();
	if (trimmed === "") return undefined;
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number.parseInt(trimmed, 10);
		if (!Number.isFinite(seconds) || seconds < 0) return undefined;
		return seconds * 1000;
	}
	const dateMs = Date.parse(trimmed);
	if (Number.isNaN(dateMs)) return undefined;
	return Math.max(0, dateMs - now);
}

/** Shared circuit-breaker state across a batch of README fetches (including fallbacks). */
export class ReadmeBatchState {
	readonly maxConsecutive503: number;
	#consecutive503 = 0;
	#stopped = false;
	#rateLimited = false;
	#retryAfterMs: number | undefined;

	constructor(maxConsecutive503: number = README_503_STOP_THRESHOLD) {
		this.maxConsecutive503 = Math.max(1, maxConsecutive503);
	}

	get stopped(): boolean {
		return this.#stopped;
	}

	get rateLimited(): boolean {
		return this.#rateLimited;
	}

	get retryAfterMs(): number | undefined {
		return this.#retryAfterMs;
	}

	#rememberRetryAfter(ms: number | undefined): void {
		if (ms === undefined) return;
		this.#retryAfterMs = this.#retryAfterMs === undefined ? ms : Math.max(this.#retryAfterMs, ms);
	}

	record(outcome: ReadmeOutcome): void {
		if (outcome.kind === "rate-limited") {
			this.#stopped = true;
			this.#rateLimited = true;
			this.#rememberRetryAfter(outcome.retryAfterMs);
			return;
		}
		if (outcome.kind === "unavailable") {
			this.#consecutive503++;
			this.#rememberRetryAfter(outcome.retryAfterMs);
			if (this.#consecutive503 >= this.maxConsecutive503 || (outcome.retryAfterMs ?? 0) > 0) {
				this.#stopped = true;
			}
			return;
		}
		if (outcome.kind === "ok" || outcome.kind === "missing") {
			this.#consecutive503 = 0;
		}
	}
}

async function fetchReadme(url: string, fetchFn: FetchFn, now: number): Promise<ReadmeOutcome> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), README_FETCH_TIMEOUT_MS);
	try {
		const response = await fetchFn(url, {
			headers: { Accept: "text/plain" },
			signal: controller.signal,
			redirect: "follow",
		});
		if (response.status === 429) {
			const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), now);
			return { kind: "rate-limited", ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
		}
		if (response.status === 503) {
			const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), now);
			return { kind: "unavailable", ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
		}
		if (response.status === 404 || response.status === 410) return { kind: "missing" };
		if (!response.ok) return { kind: "transient" };
		// A redirect must stay on the raw host (renamed repos redirect within it).
		const finalUrl = response.url === "" ? url : response.url;
		const parsed = new URL(finalUrl);
		if (parsed.protocol !== "https:" || parsed.hostname !== "raw.githubusercontent.com") {
			return { kind: "transient" };
		}
		let text: string;
		if (response.body !== null) {
			const reader = response.body.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > README_MAX_BYTES) {
					await reader.cancel().catch(() => undefined);
					return { kind: "transient" };
				}
				chunks.push(value);
			}
			text = new TextDecoder().decode(
				chunks.reduce((acc, chunk) => {
					const next = new Uint8Array(acc.byteLength + chunk.byteLength);
					next.set(acc);
					next.set(chunk, acc.byteLength);
					return next;
				}, new Uint8Array(0)),
			);
		} else {
			text = await response.text();
			if (text.length > README_MAX_BYTES) return { kind: "transient" };
		}
		return { kind: "ok", text, finalUrl };
	} catch {
		return { kind: "transient" };
	} finally {
		clearTimeout(timeout);
	}
}

export interface PreviewResolution {
	/** Resolved https image URL, or undefined when the repo has no suitable preview. */
	readonly url?: string;
	/** True when the answer is definitive (cache it); false for transient failures (retry soon). */
	readonly definitive: boolean;
	/** True when GitHub rate-limited us; the caller should stop resolving further entries. */
	readonly rateLimited?: boolean;
	/** True when the batch stopped due to 429 or sustained 503s. */
	readonly backedOff?: boolean;
}

/**
 * Resolve one plugin's preview image from its repo README. `readmeCache` memoizes README
 * fetches within a run, so monorepo siblings sharing a root README fetch it once.
 */
export async function resolvePreviewImage(
	repoUrl: string,
	fetchFn: FetchFn,
	readmeCache: Map<string, Promise<ReadmeOutcome>> = new Map(),
	batchState = new ReadmeBatchState(),
	now: number = Date.now(),
): Promise<PreviewResolution> {
	const ref = parseRepoUrl(repoUrl);
	if (ref === undefined) return { definitive: true };
	let sawTransient = false;
	const stopped = (): PreviewResolution => ({
		definitive: false,
		backedOff: true,
		...(batchState.rateLimited ? { rateLimited: true } : {}),
	});
	for (const candidate of readmeCandidates(ref)) {
		if (batchState.stopped) return stopped();
		let pending = readmeCache.get(candidate);
		if (pending === undefined) {
			pending = fetchReadme(candidate, fetchFn, now).then((outcome) => {
				batchState.record(outcome);
				return outcome;
			});
			readmeCache.set(candidate, pending);
		}
		const outcome = await pending;
		if (outcome.kind === "rate-limited") return { definitive: false, rateLimited: true, backedOff: true };
		if (outcome.kind === "unavailable" || outcome.kind === "transient") {
			sawTransient = true;
			continue;
		}
		if (outcome.kind === "missing") continue;
		const image = extractPreviewImage(outcome.text, outcome.finalUrl);
		if (image !== undefined) return { url: image, definitive: true };
	}
	return batchState.stopped ? stopped() : { definitive: !sawTransient };
}

/**
 * Hosts the preview route will fetch images from. Pi Roam's CSP (`img-src 'self' data: blob:`)
 * blocks external images in the page, so previews are proxied through the server — but only
 * from GitHub's own hosts, never an arbitrary README-supplied URL (SSRF guard). A resolved
 * image on any other host simply falls back to the generated tile.
 */
const PROXYABLE_HOSTS = ["github.com", "githubusercontent.com", "github.io"];

export function isProxyablePreviewUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "https:") return false;
		const host = parsed.hostname.toLowerCase();
		return PROXYABLE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
	} catch {
		return false;
	}
}
