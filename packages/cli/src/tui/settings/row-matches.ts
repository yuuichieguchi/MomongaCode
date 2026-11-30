export type SearchedRow = { readonly label: string; readonly value: string; readonly description: string; readonly section: string };

export const rowMatches = (row: SearchedRow, query: string): boolean => {
  const needle = query.toLowerCase();
  return [row.label, row.value, row.description, row.section].some((field) => field.toLowerCase().includes(needle));
};
