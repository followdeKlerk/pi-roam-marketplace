// The texts people read for the Marketplace plugin.

import { marketplacePlugin } from "./plugin.ts";

export const messages = marketplacePlugin.messages({
	en: {
		kindTitle: "Marketplace",
		viewTitle: "Plugin Marketplace",
		tickRead: "Browse",
		tickEdit: "Install & manage",
		note: "Browse and install community Pi Roam plugins from pi-roam-directory, refreshed automatically every 12 hours.",
		catalogUrlLabel: "Directory JSON URL",
		catalogUrlHelp: "Raw URL to pi-roam-directory data/plugins.json.",
		refreshHoursLabel: "Auto-refresh interval (hours)",
		refreshHoursHelp: "How often the plugin directory auto-updates (default: 12 hours).",
		save: "Save",
		saving: "Saving…",
		saved: "Saved",
		refresh: "Refresh directory",
		searchPlaceholder: "Search plugins, authors, categories…",
		allCategories: "All categories",
		installedOnly: "Installed",
		install: "Install",
		installing: "Installing…",
		installed: "Installed",
		remove: "Remove",
		removing: "Removing…",
		github: "GitHub",
		loading: "Loading plugin directory…",
		noMatches: "No plugins match your search.",
		pluginsCount: "plugins",
		installedCount: "installed",
		updatedLabel: "Updated",
		never: "never",
		justNow: "just now",
		installSuccess: "Installed and reloaded.",
		removeSuccess: "Removed plugin source.",
	},
});
