const POWERSHELL_SLOT_OF_OS: Readonly<Partial<Record<NodeJS.Platform, true>>> = { win32: true };

export const hasPowerShellSlot = (platform: NodeJS.Platform): boolean => POWERSHELL_SLOT_OF_OS[platform] === true;
