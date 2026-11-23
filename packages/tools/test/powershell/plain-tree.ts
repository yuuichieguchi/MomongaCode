import type { PowerShellNode } from '../../src/powershell/grammar.ts';

export const PIPELINE = 'Get-ChildItem -Path C:\\a | Select-Object Name';

export const nodesOf = (root: PowerShellNode): PowerShellNode[] => {
  const visited: PowerShellNode[] = [];
  const pending: PowerShellNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    visited.push(node);
    for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push(node.children[index] as PowerShellNode);
  }
  return visited;
};

export const commandNamesOf = (text: string, root: PowerShellNode): string[] =>
  nodesOf(root)
    .filter((node) => node.type === 'command')
    .map((command) => {
      const name = command.children.find((child) => child.type === 'command_name');
      if (name === undefined) throw new Error(`the command ${JSON.stringify(text.slice(command.start, command.end))} has no command_name child`);
      return text.slice(name.start, name.end);
    });

export const depthOf = (root: PowerShellNode): number => {
  let deepest = 0;
  const pending: Array<{ node: PowerShellNode; level: number }> = [{ node: root, level: 1 }];
  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    deepest = Math.max(deepest, entry.level);
    for (const child of entry.node.children) pending.push({ node: child, level: entry.level + 1 });
  }
  return deepest;
};

export const withRuntimeCustomSection = (runtime: Uint8Array): Uint8Array => {
  const extended = new Uint8Array(runtime.length + 4);
  extended.set(runtime);
  extended.set([0x00, 0x02, 0x01, 0x78], runtime.length);
  return extended;
};
