import type { RouteShape } from "@earendil-works/pi-roam/v1/web";

function hasControlOrMalformedChars(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
		if (code >= 0xd800 && code <= 0xdbff) {
			if (i + 1 >= value.length) {
				return true;
			}
			const next = value.charCodeAt(i + 1);
			if (next < 0xdc00 || next > 0xdfff) {
				return true;
			}
			i += 1;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return true;
		}
	}
	return false;
}

export function isValidPluginId(value: string): boolean {
	if (typeof value !== "string") {
		return false;
	}
	if (value.length === 0 || value.length > 200) {
		return false;
	}
	if (value.trim().length === 0) {
		return false;
	}
	return !hasControlOrMalformedChars(value);
}

// Use Pi Roam's view piece: the host, not the plugin, chooses the public base and workspace path.
export const marketplaceRoute: RouteShape<string | undefined> = {
	parse(parts) {
		if (parts.length === 0) return { value: undefined, inner: [] };
		const [kind, segment] = parts;
		if (parts.length !== 2 || kind !== "plugin" || !segment?.startsWith("id-")) return undefined;
		const id = segment.slice(3);
		return isValidPluginId(id) ? { value: id, inner: [] } : undefined;
	},
	format(id) {
		return id === undefined ? [] : ["plugin", `id-${id}`];
	},
};
