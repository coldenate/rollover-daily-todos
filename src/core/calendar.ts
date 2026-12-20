/** Convert an instant to the client's local calendar date. */
export function dayKey(date: Date): string {
	const year = date.getFullYear();
	if (!Number.isInteger(year) || year < 0 || year > 9999) {
		throw new RangeError('Expected a date with a four-digit year');
	}
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

export function validDay(day: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
	const date = new Date(`${day}T00:00:00Z`);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

/** Shift the date label without depending on the length or existence of a local day. */
export function shiftDay(day: string, offset: number): string {
	if (!validDay(day) || !Number.isSafeInteger(offset)) {
		throw new RangeError('Expected a calendar date and a whole day offset');
	}
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offset);
	const shifted = date.toISOString().split('T')[0];
	if (!validDay(shifted)) throw new RangeError('Result must have a four-digit year');
	return shifted;
}
