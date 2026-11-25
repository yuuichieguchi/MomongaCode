import { getAssetKeys, getRawAsset, isSea } from 'node:sea';

export type SeaAssets = { present(name: string): boolean; raw(name: string): Uint8Array };

export const seaAssets = (): SeaAssets | undefined => (isSea() ? { present: (name) => getAssetKeys().includes(name), raw: (name) => new Uint8Array(getRawAsset(name)) } : undefined);
