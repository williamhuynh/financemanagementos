/** Show a stored YYYY-MM-DD date as DD/MM/YYYY. Anything else is returned as is. */
export function formatDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}
