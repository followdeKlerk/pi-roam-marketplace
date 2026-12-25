// Curated plugin collections shipped with Marketplace. Pure data, shared by the view and tests;
// member IDs are directory plugin IDs, validated against the live catalog before each release.

export interface PluginCollection {
	readonly id: string;
	readonly title: string;
	readonly blurb: string;
	readonly pluginIds: readonly string[];
}

export const COLLECTIONS: readonly PluginCollection[] = [
	{
		id: "starter-pack",
		title: "Starter pack",
		blurb: "The essentials for a fresh Pi: browse plugins, approve bash, organise sessions, watch plan usage, search the web, and keep a task list.",
		pluginIds: [
			"ndk.marketplace",
			"badlogic.approvals",
			"dbachelder.threads",
			"awesamarth.usage",
			"work.search",
			"roam.todos",
		],
	},
	{
		id: "multi-agent-toolkit",
		title: "Multi-agent toolkit",
		blurb: "Put agents to work together: swarms, orchestrated plans, background subagents, and the checklists that keep them honest.",
		pluginIds: [
			"beowulf.swarm",
			"powerpack.fusion",
			"beowulf.orchestrator",
			"offload.tasks",
			"rcarmo.plan",
			"souliane.todo",
		],
	},
	{
		id: "look-and-feel",
		title: "Look & feel",
		blurb: "Make Pi Roam yours: full themes, Omarchy colour sync, and custom fonts for the interface, Markdown, and code.",
		pluginIds: [
			"omaroam.themes",
			"quangthai.theme",
			"vantuh.theme",
			"luongnv89.themes",
			"xingkaixin.appearance",
			"superdao.omarchy-theme",
		],
	},
];

/** The collection with this ID, or undefined. */
export function collectionById(id: string | undefined): PluginCollection | undefined {
	return COLLECTIONS.find((c) => c.id === id);
}

/**
 * Structural problems in a collections list (empty when sound): duplicate collection IDs,
 * empty collections, and duplicate or malformed member IDs within a collection.
 */
export function validateCollections(collections: readonly PluginCollection[]): string[] {
	const problems: string[] = [];
	const seenCollections = new Set<string>();
	for (const collection of collections) {
		if (!collection.id.trim()) problems.push("collection with empty id");
		if (seenCollections.has(collection.id)) problems.push(`duplicate collection id "${collection.id}"`);
		seenCollections.add(collection.id);
		if (!collection.title.trim()) problems.push(`collection "${collection.id}" has no title`);
		if (collection.pluginIds.length === 0) problems.push(`collection "${collection.id}" is empty`);
		const seenMembers = new Set<string>();
		for (const pluginId of collection.pluginIds) {
			if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pluginId)) {
				problems.push(`collection "${collection.id}" has malformed plugin id "${pluginId}"`);
			}
			if (seenMembers.has(pluginId)) problems.push(`collection "${collection.id}" lists "${pluginId}" twice`);
			seenMembers.add(pluginId);
		}
	}
	return problems;
}
