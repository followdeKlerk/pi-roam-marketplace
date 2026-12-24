// The Marketplace plugin's persisted configuration store.

import { type FacetHost, keyed, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
	clampRefreshHours,
	DEFAULT_MARKETPLACE_CONFIG,
	MarketplaceConfig,
	MarketplaceConfigPatch,
	MarketplaceId,
} from "./contract.ts";
import { marketplacePlugin } from "./plugin.ts";

const Configs = marketplacePlugin.document("configs", {
	schema: MarketplaceConfig,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ ...DEFAULT_MARKETPLACE_CONFIG }),
	checkpointWhen: () => true,
});

export const MarketplaceStore = marketplacePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		configs: keyed(MarketplaceConfig),
		set: method(obj({ thing: MarketplaceId, patch: MarketplaceConfigPatch })),
		clear: method(obj({ thing: MarketplaceId })),
	},
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(MarketplaceStore, (_params, self) => {
		const configs = self.document(Configs);
		return {
			configs,
			set: async ({ thing, patch }, ctx) => {
				await configs.change(
					thing,
					(draft) => {
						if (patch.catalogUrl !== undefined) {
							const url = patch.catalogUrl.trim();
							if (url.length > 0) draft.catalogUrl = url;
						}
						if (patch.refreshHours !== undefined) {
							draft.refreshHours = clampRefreshHours(patch.refreshHours, draft.refreshHours);
						}
					},
					ctx,
				);
				return null;
			},
			clear: async ({ thing }, ctx) => {
				await configs.retire(thing, ctx);
				return null;
			},
		};
	});
}
