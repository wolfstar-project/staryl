/** Tolgee tag → the locale code of the repository, for the language the project still has under the older tag. */
export const LANGUAGE_RENAMES = {
	en: "en-US",
} satisfies Readonly<Record<string, string>>;

export interface ProjectLanguage {
	id: number;
	tag: string;
	name: string;
	originalName: string;
	flagEmoji?: string | null;
}

export interface LanguageRenamePlan {
	/** Languages whose tag changes. */
	rename: Array<{ language: ProjectLanguage; to: string }>;
	/** New tags the project already has. */
	done: Array<string>;
	/** Old tags the project has none of, and no language under the new tag either. */
	missing: Array<string>;
	/** Old and new tag both exist: Tolgee cannot rename one onto the other. */
	conflicts: Array<string>;
}

/**
 * Decide what a rename run does, from the languages the project has now. It never deletes
 * or merges a language: an old tag whose new tag exists as well is reported as a conflict.
 */
export function planLanguageRenames(
	languages: ReadonlyArray<ProjectLanguage>,
	renames: Readonly<Record<string, string>> = LANGUAGE_RENAMES,
): LanguageRenamePlan {
	const byTag = new Map(languages.map((language) => [language.tag, language]));
	const plan: LanguageRenamePlan = {
		rename: [],
		done: [],
		missing: [],
		conflicts: [],
	};
	for (const [from, to] of Object.entries(renames)) {
		const language = byTag.get(from);
		const target = byTag.get(to);
		if (language && target) {
			plan.conflicts.push(`${from} → ${to}`);
		} else if (language) {
			plan.rename.push({ language, to });
		} else if (target) {
			plan.done.push(to);
		} else {
			plan.missing.push(`${from} → ${to}`);
		}
	}
	return plan;
}
