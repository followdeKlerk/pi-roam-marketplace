// The Marketplace plugin on the server: serves MarketplaceKind with 12-hour background auto-refresh.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { MarketplaceClient } from "./catalog-client.ts";
import { DEFAULT_MARKETPLACE_CONFIG, MarketplaceKind } from "./contract.ts";
import { MarketplaceStore, serveStore } from "./store.ts";

/** Check every 30 minutes whether the 12-hour (or configured) cache TTL has elapsed. */
const AUTO_REFRESH_CHECK_MS = 30 * 60 * 1000;

export default defineFacet((host) => {
	serveStore(host);
	const client = new MarketplaceClient();

	// Keep the default catalog fresh automatically every 12 hours in the background.
	const timer = setInterval(() => {
		void client
			.getCatalogEntries(DEFAULT_MARKETPLACE_CONFIG.catalogUrl, DEFAULT_MARKETPLACE_CONFIG.refreshHours, false)
			.catch(() => {
				// Retry on the next interval or manual refresh.
			});
	}, AUTO_REFRESH_CHECK_MS);
	timer.unref();

	thingServer(host, MarketplaceKind, {
		implement: ({ thing, self }) => {
			const store = self.get(MarketplaceStore, {});
			const value = store.configs.at(thing);
			const configOf = () => value.value ?? DEFAULT_MARKETPLACE_CONFIG;

			return {
				catalogUrl: () => self.derive([value], ([cfg]) => cfg.catalogUrl),
				refreshHours: () => self.derive([value], ([cfg]) => cfg.refreshHours),

				listCatalog: async ({ refresh }, ctx) => {
					const cfg = configOf();
					return client.listCatalog(cfg.catalogUrl, cfg.refreshHours, refresh === true, ctx.abortSignal);
				},

				installPlugin: async ({ id, repoUrl, installCmd }, ctx) => {
					return client.installPlugin({ id, repoUrl, installCmd }, ctx.abortSignal);
				},

				removePlugin: async ({ source }, ctx) => {
					return client.removePlugin(source, ctx.abortSignal);
				},

				updatePlugin: async ({ source }, ctx) => {
					return client.updatePlugin(source, ctx.abortSignal);
				},

				configure: (patch, ctx) => store.set({ thing, patch }, ctx),
			};
		},

		making: async ({ thing, input }, ctx) => {
			if (input.catalogUrl === undefined && input.refreshHours === undefined) return;
			await (await ctx.get(MarketplaceStore, {})).set({ thing, patch: input }, ctx);
		},

		deleted: async (thing, ctx) => {
			await (await ctx.get(MarketplaceStore, {})).clear({ thing }, ctx);
		},
	});
});
