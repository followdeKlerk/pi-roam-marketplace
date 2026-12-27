export type InstallSpec =
	| { readonly kind: "direct"; readonly source: string }
	| {
			readonly kind: "monorepo";
			readonly cloneUrl: string;
			readonly dirName: string;
			readonly subpath: string;
	  };

/**
 * Determine how to install a catalog plugin without shell interpolation:
 * 1. `npm:<pkg>` from `installCmd`
 * 2. Monorepo subdir from `repoUrl` (`/tree/<branch>/<subpath>`) when `installCmd` doesn't specify a root `git:`/`npm:` source
 * 3. Direct `git:...` or `https://github.com/<owner>/<repo>` source
 */
export function resolveInstallSpec(plugin: { readonly repoUrl: string; readonly installCmd: string }): InstallSpec {
	const cmd = plugin.installCmd.trim();
	const repo = plugin.repoUrl.trim();

	// 1. npm package: strict name grammar only. A catalog entry must not be
	// able to smuggle file:/URL/tarball/placeholder sources past the review.
	const npmMatch = /\bnpm:([^\s"'`#]+)/i.exec(cmd);
	if (npmMatch?.[1]) {
		const pkg = npmMatch[1];
		if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._+-]*)?$/.test(pkg))
			throw new Error(`Unsupported npm install source "npm:${pkg}".`);
		return { kind: "direct", source: `npm:${pkg}` };
	}

	// 2. Explicit git: source in install_cmd: github.com owner/repo only
	// (optionally https://-prefixed, optionally @ref). No ext::, ssh,
	// upload-pack flags, or other hosts.
	const gitMatch = /\bgit:([^\s"'`#]+)/i.exec(cmd);
	if (gitMatch?.[1]) {
		const src = gitMatch[1];
		if (!/^(https:\/\/)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(@[A-Za-z0-9][A-Za-z0-9._/-]*)?$/.test(src))
			throw new Error(`Unsupported git install source "git:${src}".`);
		return { kind: "direct", source: `git:${src}` };
	}

	// 3. Monorepo subdir URL: https://github.com/<owner>/<repo>/tree/<branch>/<subpath>
	const treeMatch = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/tree\/[^/\s]+\/(.+?)\/?$/i.exec(repo);
	if (treeMatch?.[1] && treeMatch[2] && treeMatch[3]) {
		const owner = treeMatch[1];
		const repoName = treeMatch[2];
		const subpath = treeMatch[3].replace(/^\/+|\/+$/g, "");
		if (!subpath.includes("..")) {
			return {
				kind: "monorepo",
				cloneUrl: `https://github.com/${owner}/${repoName}.git`,
				dirName: `${owner.length}-${owner}__${repoName}`.replace(/[^a-zA-Z0-9._-]/g, "_"),
				subpath,
			};
		}
	}

	// 4. Direct https://github.com/<owner>/<repo> in install_cmd or repoUrl
	const urlMatch =
		/(https:\/\/github\.com\/[^/\s"'`#]+\/[^/\s"'`#]+)/i.exec(cmd) ??
		/(https:\/\/github\.com\/[^/\s"'`#]+\/[^/\s"'`#]+)/i.exec(repo);
	if (urlMatch?.[1]) {
		return { kind: "direct", source: urlMatch[1].replace(/\/+$/, "") };
	}

	throw new Error(`Could not determine an install source from "${cmd || repo}".`);
}

/** Never execute a caller-supplied install target. Match the exact reviewed source to the current catalog. */
export function reviewedEntry<T extends { readonly id: string; readonly repoUrl: string; readonly installCmd: string }>(
	entries: readonly T[],
	reviewed: Pick<T, "id" | "repoUrl" | "installCmd">,
): T {
	const entry = entries.find((p) => p.id === reviewed.id);
	if (!entry || entry.repoUrl !== reviewed.repoUrl || entry.installCmd !== reviewed.installCmd)
		throw new Error("Install source changed. Refresh the directory and review again.");
	return entry;
}
