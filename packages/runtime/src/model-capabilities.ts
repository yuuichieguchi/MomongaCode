import { isConversationCapabilities, modelRequestRefusal } from '@momonga/protocol';
import type { Capabilities, ModelCapabilities } from '@momonga/protocol';

export const ownCapabilitiesOf = (capabilities: ModelCapabilities, display: string): Capabilities => {
  if (isConversationCapabilities(capabilities)) throw new Error(modelRequestRefusal(display, capabilities));
  return capabilities;
};

export const windowOf = (capabilities: ModelCapabilities): number | undefined => (isConversationCapabilities(capabilities) ? undefined : capabilities.contextWindow);

export const imageInputUnsupportedText = (display: string): string => `the model "${display}" does not declare image input`;
