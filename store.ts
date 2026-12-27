// The Marketplace plugin's persisted configuration store.

import { createHash } from "node:crypto";
import { bool, type FacetHost, keyed, method, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import {
	clampRefreshHours,
	DEFAULT_MARKETPLACE_CONFIG,
	MAX_SAVED_IDS,
	MarketplaceConfig,
	MarketplaceConfigPatch,
	MarketplaceId,
	SavedResult,
} from "./contract.ts";
import { marketplacePlugin } from "./plugin.ts";
import { isValidPluginId } from "./share.ts";

const Configs = marketplacePlugin.document("configs", {
	schema: MarketplaceConfig,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ ...DEFAULT_MARKETPLACE_CONFIG }),
	checkpointWhen: () => true,
});

const SavedBookmarks = marketplacePlugin.document("saved", {
	schema: SavedResult,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ ids: [] }),
	checkpointWhen: () => true,
});

export const MarketplaceStore = marketplacePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		configs: keyed(MarketplaceConfig),
		set: method(obj({ thing: MarketplaceId, patch: MarketplaceConfigPatch })),
		clear: method(obj({ thing: MarketplaceId })),
		listSaved: method(obj({ thing: MarketplaceId, person: str() }), SavedResult),
		setSaved: method(
			obj({ thing: MarketplaceId, person: str(), catalogUrl: str(), id: str(), saved: bool() }),
			SavedResult,
		),
	},
});

// Keep the directory prefix so its private document keys can be retired on deletion.
function savedKey(thing: MarketplaceId, person: string, catalogUrl: string): string {
	return `${thing}:${createHash("sha256")
		.update(JSON.stringify([person, catalogUrl]))
		.digest("hex")}`;
}

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(MarketplaceStore, (_params, self) => {
		const configs = self.document(Configs);
		const bookmarks = self.document(SavedBookmarks);
		return {
			configs,
			listSaved: ({ thing, person }, ctx) =>
				self.tx(async (tx) => {
					const config = await tx.draft(configs, thing);
					const saved = await tx.draft(bookmarks, savedKey(thing, person, config.catalogUrl));
					return { ids: [...saved.ids] };
				}, ctx),
			setSaved: ({ thing, person, id, saved, catalogUrl }, ctx) =>
				self.tx(async (tx) => {
					const config = await tx.draft(configs, thing);
					if (config.catalogUrl !== catalogUrl) throw new Error("Directory changed. Refresh before saving.");
					if (!isValidPluginId(id) || id.trim() !== id) throw new Error("Invalid plugin ID");
					const draft = await tx.draft(bookmarks, savedKey(thing, person, catalogUrl));
					const index = draft.ids.indexOf(id);
					if (saved && index === -1) {
						if (draft.ids.length >= MAX_SAVED_IDS)
							throw new Error(`Cannot save more than ${MAX_SAVED_IDS} plugins`);
						draft.ids.push(id);
					} else if (!saved && index !== -1) draft.ids.splice(index, 1);
					return { ids: [...draft.ids] };
				}, ctx),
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
				for await (const key of bookmarks.keys(ctx)) {
					if (key.startsWith(`${thing}:`)) await bookmarks.retire(key, ctx);
				}
				await configs.retire(thing, ctx);
				return null;
			},
		};
	});
}
