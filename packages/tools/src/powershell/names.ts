import { POWERSHELL_ALIASES } from './aliases.ts';
import type { PowerShellEdition } from './edition.ts';

const EXECUTABLE_SUFFIX = '.exe';

type PlainName = { readonly name: string; readonly aliasable: boolean };

const plainNameOf = (text: string): PlainName => {
  const name = text.replaceAll('\\', '/').toLowerCase();
  const lastComponent = name.slice(name.lastIndexOf('/') + 1);
  if (lastComponent.endsWith(EXECUTABLE_SUFFIX)) return { name: name.slice(0, -EXECUTABLE_SUFFIX.length), aliasable: false };
  return { name, aliasable: !name.includes('/') };
};

const aliasTargetOf = (edition: PowerShellEdition, plain: PlainName): string | undefined =>
  plain.aliasable && Object.hasOwn(POWERSHELL_ALIASES[edition], plain.name) ? POWERSHELL_ALIASES[edition][plain.name] : undefined;

export const commandNameOf =
  (edition: PowerShellEdition) =>
  (text: string): string => {
    const plain = plainNameOf(text);
    return aliasTargetOf(edition, plain) ?? plain.name;
  };

export const ruleNamesOf =
  (edition: PowerShellEdition) =>
  (word: string): string[] => {
    const plain = plainNameOf(word);
    const target = aliasTargetOf(edition, plain);
    return target === undefined || target === plain.name ? [plain.name] : [plain.name, target];
  };

export const identityOf = (canonicalName: string): string => canonicalName.slice(canonicalName.lastIndexOf('/') + 1);
