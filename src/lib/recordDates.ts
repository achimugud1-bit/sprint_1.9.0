/** Parse a date-only value without letting JS silently roll invalid days into the next month. */
export function isoDateUtc(value: unknown): number | null {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

export function isIsoCalendarDate(value: unknown): value is string {
  return isoDateUtc(value) !== null;
}

export function moneyDateError({ status, deliveredDate, receivedDate }: {
  status: string; deliveredDate?: string | null; receivedDate?: string | null;
}): string | null {
  if ((status === 'delivered' || deliveredDate != null && deliveredDate !== '') && !isIsoCalendarDate(deliveredDate)) {
    return 'Enter a valid delivery date.';
  }
  if ((status === 'received' || receivedDate != null && receivedDate !== '') && !isIsoCalendarDate(receivedDate)) {
    return 'Enter a valid payment date.';
  }
  return null;
}
