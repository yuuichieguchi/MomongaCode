export type ModelChange = { previousModel: string; model: string };

export type ModelSwitch = { from: string; to: string };

export const netModelSwitch = (changes: ReadonlyArray<ModelChange>): ModelSwitch | undefined => {
  const first = changes[0];
  const last = changes.at(-1);
  if (first === undefined || last === undefined || first.previousModel === last.model) return undefined;
  return { from: first.previousModel, to: last.model };
};
