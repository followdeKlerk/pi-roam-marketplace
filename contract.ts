// The Marketplace plugin's contract: seeded directory kind, schemas, and view ID.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	obj,
	opt,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { marketplacePlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** Default marketplace configuration: exomoon0/pi-roam-directory refreshed every 12 hours. */
export const DEFAULT_MARKETPLACE_CONFIG = {
	catalogUrl: "https://raw.githubusercontent.com/exomoon0/pi-roam-directory/main/data/plugins.json",
	refreshHours: 12,
} as const;

export const MARKETPLACE_CONFIG_FIELDS = {
	catalogUrl: str(),
	refreshHours: int(),
};

export const MarketplaceConfig = obj(MARKETPLACE_CONFIG_FIELDS);
export type MarketplaceConfig = Static<typeof MarketplaceConfig>;

export const MarketplaceConfigPatch = obj({
	catalogUrl: opt(str()),
	refreshHours: opt(int()),
});
export type MarketplaceConfigPatch = Static<typeof MarketplaceConfigPatch>;

export const CatalogPlugin = obj({
	id: str(),
	name: str(),
	category: str(),
	description: str(),
	repoUrl: str(),
	installCmd: str(),
	authorName: str(),
	authorGithub: opt(str()),
	notes: opt(str()),
	version: opt(str()),
	checkedAt: opt(str()),
	requirements: opt(str()),
	installedVersion: opt(str()),
	installed: bool(),
	installedSource: opt(str()),
	isNew: opt(bool()),
	/** Same-origin preview image route for this plugin, when its README had a suitable screenshot. */
	previewUrl: opt(str()),
});
export type CatalogPlugin = Static<typeof CatalogPlugin>;

export const CatalogResult = obj({
	fetchedAt: int(),
	plugins: arr(CatalogPlugin),
});
export type CatalogResult = Static<typeof CatalogResult>;

export const InstallResult = obj({
	ok: bool(),
	pluginId: str(),
	source: str(),
	output: str(),
});
export type InstallResult = Static<typeof InstallResult>;

export const RemoveResult = obj({
	ok: bool(),
	source: str(),
	output: str(),
});
export type RemoveResult = Static<typeof RemoveResult>;

/** Maximum number of saved plugin IDs per person, directory, and catalog URL. */
export const MAX_SAVED_IDS = 200;

export const SavedResult = obj({
	ids: arr(str()),
});
export type SavedResult = Static<typeof SavedResult>;

export const SetSavedInput = obj({
	id: str(),
	saved: bool(),
	catalogUrl: str(),
});
export type SetSavedInput = Static<typeof SetSavedInput>;

/** View ID for the built-in Marketplace browser view. */
export const MarketplaceView = marketplacePlugin.view("browse");

/**
 * Marketplace kind: seeded once in Pi so you can browse, review and install
 * community plugins from pi-roam-directory with 12-hour catalog refreshes.
 */
export const MarketplaceKind = marketplacePlugin.thing("directory", {
	version: 1,
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: MARKETPLACE_CONFIG_FIELDS,
	methods: {
		listCatalog: method(obj({ refresh: opt(bool()) }), CatalogResult),
		listSaved: method(obj({}), SavedResult),
		setSaved: method(SetSavedInput, SavedResult),
		installPlugin: method(
			obj({
				id: str(),
				repoUrl: str(),
				installCmd: str(),
			}),
			InstallResult,
		),
		removePlugin: method(obj({ source: str() }), RemoveResult),
		updatePlugin: method(obj({ source: str() }), RemoveResult),
		configure: method(MarketplaceConfigPatch),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["catalogUrl", "refreshHours", "listCatalog", "listSaved", "setSaved"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "installPlugin", "removePlugin", "updatePlugin", "configure"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: MarketplaceConfigPatch,
	seed: { name: "Marketplace", input: {} },
});

export type MarketplaceId = IdOf<typeof MarketplaceKind>;
export const MarketplaceId = str<MarketplaceId>();

/** Clamp auto-refresh interval to a sensible range (1 to 168 hours). */
export function clampRefreshHours(
	value: number | undefined,
	fallback: number = DEFAULT_MARKETPLACE_CONFIG.refreshHours,
): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	return Math.max(1, Math.min(168, Math.round(value)));
}

/** Compare dotted versions: negative when a < b, 0 when equal, positive when a > b. Prerelease sorts before release. */
export function compareVersions(a: string, b: string): number {
	const parse = (v: string) => {
		const [core, pre] = v.split("-", 2);
		return { parts: (core ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
	};
	const pa = parse(a);
	const pb = parse(b);
	for (let i = 0; i < Math.max(pa.parts.length, pb.parts.length); i++) {
		const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
		if (diff !== 0) return diff;
	}
	if (pa.pre === pb.pre) return 0;
	if (pa.pre === undefined) return 1;
	if (pb.pre === undefined) return -1;
	return pa.pre < pb.pre ? -1 : 1;
}

/** Stable key grouping an author's plugins: their GitHub URL when known, else their name. */
export function authorKey(plugin: { readonly authorName: string; readonly authorGithub?: string }): string {
	const github = plugin.authorGithub?.trim().replace(/\/+$/, "").toLowerCase();
	if (github) return github;
	return `name:${plugin.authorName.trim().toLowerCase() || "unknown"}`;
}

/** True when an installed plugin's catalog version is newer than the installed one. */
export function hasUpdate(plugin: {
	readonly installed: boolean;
	readonly version?: string;
	readonly installedVersion?: string;
}): boolean {
	return (
		plugin.installed &&
		plugin.version !== undefined &&
		plugin.installedVersion !== undefined &&
		compareVersions(plugin.version, plugin.installedVersion) > 0
	);
}

/** How many plugins in the list have an update available. Unknown installed state counts as none. */
export function countUpdates(
	plugins: readonly {
		readonly installed: boolean;
		readonly version?: string;
		readonly installedVersion?: string;
	}[],
): number {
	return plugins.filter(hasUpdate).length;
}
