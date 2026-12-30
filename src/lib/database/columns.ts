/** Drops the keys a caller left `undefined`, which mean "do not touch" and not "clear". */
export function defined<T extends object>(data: T) {
	return Object.fromEntries(
		Object.entries(data).filter(([, value]) => value !== undefined),
	) as T;
}

/** Equality on each named field, `null` meaning the column is empty. */
export function equals<T extends object>(filter: T) {
	return filter as { [K in keyof T]: Exclude<T[K], undefined> };
}
