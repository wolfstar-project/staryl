/**
 * A write the database refused for a reason a caller answers: `unique-violation` when the row's key
 * is taken, `record-not-found` when the row to change is gone.
 */
export type DatabaseErrorCode = "unique-violation" | "record-not-found";

export function getDatabaseErrorCode(error: unknown): DatabaseErrorCode | null {
	if (typeof error !== "object" || error === null) return null;
	const { code, sqlState } = error as { code?: unknown; sqlState?: unknown };
	if (code === "record-not-found") return code;
	return code === "unique-violation" || sqlState === "23505"
		? "unique-violation"
		: null;
}

/** For a write that has to reach a row: fails as `record-not-found` when it reached none. */
export function assertFound<T>(row: T | null): T {
	if (row !== null) return row;
	throw Object.assign(new Error("The row to change does not exist"), {
		code: "record-not-found" satisfies DatabaseErrorCode,
	});
}
