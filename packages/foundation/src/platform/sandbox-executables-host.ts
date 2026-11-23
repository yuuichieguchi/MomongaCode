import { readFileBytesSync } from '../node-file-system.ts';
import { checkedBusybox } from './busybox-asset.ts';
import { checkedMxcExecutor } from './mxc-executor-asset.ts';

export const hostCheckedMxcExecutor = (file: string, sha256: string): (() => string) => checkedMxcExecutor(file, sha256, readFileBytesSync);

export const hostCheckedBusybox = (file: string, sha256: string): (() => string) => checkedBusybox(file, sha256, readFileBytesSync);
