// The Marketplace plugin on the server: serves MarketplaceKind with 12-hour background auto-refresh.

import { contribute, defineFacet, type Reference } from "@earendil-works/pi-roam/v1";
import { Http, type HttpResponse, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { MarketplaceClient } from "./catalog-client.ts";
import { DEFAULT_MARKETPLACE_CONFIG, MarketplaceKind } from "./contract.ts";
import { reviewedEntry } from "./install-spec.ts";
import { marketplacePlugin, PREVIEW_ROUTE } from "./plugin.ts";
import { MarketplaceStore, serveStore } from "./store.ts";

/** Check every 30 minutes whether the 12-hour (or configured) cache TTL has elapsed. */
const AUTO_REFRESH_CHECK_MS = 30 * 60 * 1000;

export default defineFacet((host) => {
	serveStore(host);
	const client = new MarketplaceClient();

	// Card preview images, same-origin because the page's CSP blocks external images.
	// Only catalog plugins with a resolved GitHub-hosted preview are served (see catalog-client).
	// SignIns is acquired here, at facet construction: acquiring it inside a method call
	// hangs, and acquiring it in the thing's construction blocks activation where the
	// sign-in plugin is not served (tests).
	let signIns: Reference<typeof SignIns> | undefined;
	contribute(host, marketplacePlugin.id("preview"), (self) => {
		signIns = self.get(SignIns, {});
		self.contribute(Http, {
			routes: {
				[`GET ${PREVIEW_ROUTE}/:plugin`]: {
					handler: async (request): Promise<HttpResponse> => {
						const pluginId = request.params.plugin ?? "";
						const image = await client.getPreviewImage(pluginId);
						if (image === undefined) return { kind: "error", status: 404, message: "no preview" };
						return {
							kind: "bytes",
							mime: image.mime,
							size: image.bytes.byteLength,
							inline: true,
							headers: { "cache-control": "private, max-age=86400" },
							read: async (offset, length) => image.bytes.subarray(offset, offset + length),
						};
					},
				},
			},
		});
	});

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
					const catalog = await client.listCatalog(
						cfg.catalogUrl,
						cfg.refreshHours,
						refresh === true,
						ctx.abortSignal,
					);
					// Preview images load through our route, which needs a signed-in request;
					// an <img> carries no bearer, so sign each preview address for this person.
					const principal = ctx.principal;
					if (principal?.kind !== "person" || principal.signIn === undefined) return catalog;
					const signIn = principal.signIn;
					if (signIns === undefined) return catalog;
					const signInsRef = signIns;
					const plugins = await Promise.all(
						catalog.plugins.map(async (plugin) => {
							if (plugin.previewUrl === undefined) return plugin;
							try {
								const { url } = await signInsRef.urlToken(
									{ signIn, path: plugin.previewUrl, lasts: "day" },
									ctx,
								);
								return { ...plugin, previewUrl: url };
							} catch {
								const { previewUrl: _dropped, ...rest } = plugin;
								return rest;
							}
						}),
					);
					return { ...catalog, plugins };
				},

				listSaved: async (_input, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") return { ids: [] };
					return store.listSaved(
						{
							thing,
							person: principal.person,
						},
						ctx,
					);
				},

				setSaved: async ({ id, saved, catalogUrl }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw new Error("Saved bookmarks are only available for people");
					}
					return store.setSaved(
						{
							thing,
							person: principal.person,
							id,
							saved,
							catalogUrl,
						},
						ctx,
					);
				},

				installPlugin: async ({ id, repoUrl, installCmd }, ctx) => {
					const cfg = configOf();
					const { entries } = await client.getCatalogEntries(
						cfg.catalogUrl,
						cfg.refreshHours,
						false,
						ctx.abortSignal,
					);
					if (cfg.catalogUrl !== configOf().catalogUrl)
						throw new Error("Directory changed. Review the installation again.");
					const entry = reviewedEntry(entries, { id, repoUrl, installCmd });
					return client.installPlugin(entry, ctx.abortSignal);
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
