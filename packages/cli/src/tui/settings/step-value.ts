export const stepValue = <T>(ring: readonly T[], current: T, direction: 1 | -1, usable: (value: T) => boolean): T => {
  const count = ring.length;
  const found = ring.indexOf(current);
  const start = found >= 0 ? found : direction === 1 ? -1 : count;
  for (let step = 1; step <= count; step += 1) {
    const candidate = ring[(((start + direction * step) % count) + count) % count];
    if (candidate !== undefined && usable(candidate)) return candidate;
  }
  return current;
};
