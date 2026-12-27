import { type CatalogPlugin, hasUpdate } from "./contract.ts";
import styles from "./marketplace.module.css";

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+$/;

export interface ReleaseLink {
	readonly repo: string;
	readonly url: string;
}

export interface UpdateGroup {
	readonly source: string;
	readonly primary: CatalogPlugin;
	readonly plugins: readonly CatalogPlugin[];
	readonly updated: readonly CatalogPlugin[];

	readonly releaseLinks: readonly ReleaseLink[];
}

export interface GroupedUpdates {
	readonly groups: readonly UpdateGroup[];
	readonly unknown: readonly CatalogPlugin[];
}

/** Return a validated GitHub releases URL for a repository URL, or undefined if not a valid GitHub repo. */
export function releasesUrl(repoUrl: string | undefined): string | undefined {
	if (!repoUrl) return undefined;
	let parsed: URL;
	try {
		parsed = new URL(repoUrl.trim());
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:") return undefined;
	if (parsed.username || parsed.password || parsed.port) return undefined;
	const host = parsed.hostname.toLowerCase();
	if (host !== "github.com" && host !== "www.github.com") return undefined;
	const segments = parsed.pathname.split("/").filter(Boolean);
	if (segments.length < 2) return undefined;
	const owner = segments[0] ?? "";
	const repo = (segments[1] ?? "").replace(/\.git$/i, "");
	if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo) || repo === "." || repo === "..") {
		return undefined;
	}
	return `https://github.com/${owner}/${repo}/releases`;
}

function repoFromReleasesUrl(url: string): string {
	return new URL(url).pathname.replace(/^\/|\/releases$/g, "");
}

function collectReleaseLinks(plugins: readonly CatalogPlugin[]): readonly ReleaseLink[] {
	const seen = new Set<string>();
	const links: ReleaseLink[] = [];
	for (const plugin of plugins) {
		const url = releasesUrl(plugin.repoUrl);
		if (!url || seen.has(url)) continue;
		seen.add(url);
		links.push({ repo: repoFromReleasesUrl(url), url });
	}
	return links;
}

/** Group actionable updates by exact installedSource, keeping all installed siblings together and unknown sources separate. */
export function groupUpdates(
	plugins: readonly CatalogPlugin[],
	matches: readonly CatalogPlugin[] = plugins,
): GroupedUpdates {
	const updatedBySource = new Map<string, CatalogPlugin[]>();
	const unknown: CatalogPlugin[] = [];

	for (const plugin of matches) {
		if (!hasUpdate(plugin)) continue;
		const source = plugin.installedSource;
		if (!source || source.trim().length === 0) {
			unknown.push(plugin);
			continue;
		}
		const list = updatedBySource.get(source);
		if (list) {
			list.push(plugin);
		} else {
			updatedBySource.set(source, [plugin]);
		}
	}

	const siblings = new Map<string, CatalogPlugin[]>();
	for (const plugin of plugins) {
		const source = plugin.installedSource;
		if (!plugin.installed || !source || !updatedBySource.has(source)) continue;
		const list = siblings.get(source);
		if (list) list.push(plugin);
		else siblings.set(source, [plugin]);
	}
	const groups: UpdateGroup[] = [];
	for (const [source, updated] of updatedBySource) {
		const primary = updated[0];
		if (!primary) continue;
		const allAffected = siblings.get(source) ?? updated;
		groups.push({
			source,
			primary,
			plugins: allAffected,
			updated,
			releaseLinks: collectReleaseLinks(allAffected),
		});
	}

	return { groups, unknown };
}

function formatVersions(plugin: CatalogPlugin, changed: boolean): string {
	const installed = plugin.installedVersion ?? "unknown";
	const directory = plugin.version ?? "unknown";
	if (!changed && installed === directory) {
		return `${installed} (unchanged)`;
	}
	return changed ? `${installed} → ${directory}` : `${installed} (also installed)`;
}

export function UpdateReview({
	plugins,
	matches,
	busy,
	onReview,
}: {
	plugins: readonly CatalogPlugin[];
	matches: readonly CatalogPlugin[];
	busy: boolean;
	onReview?: (plugin: CatalogPlugin) => void;
}) {
	const { groups, unknown } = groupUpdates(plugins, matches);
	if (groups.length === 0 && unknown.length === 0) return null;

	const totalUpdates = groups.reduce((sum, group) => sum + group.updated.length, 0) + unknown.length;

	return (
		<section className={styles.updateReview} aria-label="Available updates">
			<header>
				<h2>{totalUpdates === 1 ? "1 update shown" : `${totalUpdates} updates shown`}</h2>
				<p>Installed → listed version. Updating a source affects all its plugins.</p>
			</header>

			{groups.length > 0 && (
				<ul>
					{groups.map((group) => (
						<li key={group.source} className={styles.reviewItem}>
							<div>
								<strong>Source</strong> <code>{group.source}</code>
							</div>
							<ul>
								{group.plugins.map((plugin) => {
									const changed = hasUpdate(plugin);
									return (
										<li key={plugin.id}>
											<span>{plugin.name}</span> <span>{formatVersions(plugin, changed)}</span>
										</li>
									);
								})}
							</ul>
							<div className={styles.reviewActions}>
								{group.releaseLinks.map((link) => (
									<a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer">
										{group.releaseLinks.length === 1 ? "Releases" : `Releases (${link.repo})`}
									</a>
								))}
								<button
									type="button"
									disabled={busy || !onReview}
									data-marketplace-review-update={group.primary.id}
									onClick={() => onReview?.(group.primary)}
								>
									Review update
								</button>
							</div>
						</li>
					))}
				</ul>
			)}

			{unknown.length > 0 && (
				<div>
					<h3>Unknown source</h3>
					<p>Installed source could not be matched. Update manually outside Marketplace.</p>
					<ul>
						{unknown.map((plugin) => {
							const url = releasesUrl(plugin.repoUrl);
							return (
								<li key={plugin.id} className={styles.reviewItem}>
									<div>
										<span>{plugin.name}</span> <span>{formatVersions(plugin, true)}</span>
									</div>
									{url && (
										<div className={styles.reviewActions}>
											<a href={url} target="_blank" rel="noopener noreferrer">
												Releases
											</a>
										</div>
									)}
								</li>
							);
						})}
					</ul>
				</div>
			)}
		</section>
	);
}
