import type { ContentPart } from './open-responses.ts';
import type { AttachedFilePart, ImageAttachment, MessageAttachment, UserShellRecord } from './run-types.ts';
import type { PeerSenderMetadata } from './session-messaging.ts';

export const TOOL_OUTPUT_TAG = 'tool_output';

export const ATTACHED_FILE_TAG = 'attached_file';

export const USER_SHELL_TAG = 'user_shell_command';

export const FORGE_ISSUE_TAG = 'forge_issue';

export const PEER_MESSAGE_TAG = 'peer_message';

export const sessionFenceOf = (session: { fenceNonce: string }): string => session.fenceNonce;

export const FENCE_BOUNDARY_MARKER = '[fence-boundary]';

export const FENCE_BOUNDARY_LENGTH = 32;

const withoutBoundary = (text: string, boundary: string): string => text.replaceAll(boundary, FENCE_BOUNDARY_MARKER);

const fenceHeadOf = (tag: string, attributes: Readonly<Record<string, string>>, boundary: string): string =>
  `<${tag}${Object.entries(attributes).map(([name, value]) => ` ${name}=${JSON.stringify(value)}`).join('')} boundary="${boundary}">\n`;

const fenceTailOf = (tag: string, boundary: string): string => `\n</${tag} boundary="${boundary}">`;

export const fenceUntrusted = (tag: string, attributes: Readonly<Record<string, string>>, text: string, boundary: string): string =>
  `${fenceHeadOf(tag, attributes, boundary)}${withoutBoundary(text, boundary)}${fenceTailOf(tag, boundary)}`;

const isFencedBy = (text: string, tag: string, attributes: Readonly<Record<string, string>>, boundary: string): boolean => {
  const head = fenceHeadOf(tag, attributes, boundary);
  const tail = fenceTailOf(tag, boundary);
  return text.length >= head.length + tail.length && text.startsWith(head) && text.endsWith(tail) && !text.slice(head.length, text.length - tail.length).includes(boundary);
};

export const fenceToolOutput = (call: string, tool: string, output: string, boundary: string): string => {
  const attributes = { call, tool };
  return isFencedBy(output, TOOL_OUTPUT_TAG, attributes, boundary) ? output : fenceUntrusted(TOOL_OUTPUT_TAG, attributes, output, boundary);
};

export const imageDataUrl = (image: ImageAttachment): string => `data:${image.mediaType};base64,${image.data}`;

export const userShellText = (record: Pick<UserShellRecord, 'command' | 'exitCode' | 'output'>, sessionBoundary: string): string =>
  fenceUntrusted(USER_SHELL_TAG, { command: record.command, exit_code: record.exitCode === null ? '' : String(record.exitCode) }, record.output, sessionBoundary);

export const isUserShellText = (text: string, sessionBoundary: string): boolean =>
  text.startsWith(`<${USER_SHELL_TAG} `) && text.endsWith(fenceTailOf(USER_SHELL_TAG, sessionBoundary)) && text.includes(`boundary="${sessionBoundary}">\n`);

export const attachedFileText = (part: AttachedFilePart, sessionBoundary: string): string => fenceUntrusted(ATTACHED_FILE_TAG, { path: part.path }, part.content, sessionBoundary);

export const attachmentText = (part: MessageAttachment, sessionBoundary: string): string => {
  if (part.type === 'attached_file') return attachedFileText(part, sessionBoundary);
  if (part.type === 'forge_issue') return fenceUntrusted(FORGE_ISSUE_TAG, { issue: part.issue }, part.content, sessionBoundary);
  return part.text;
};

export type UserMessageExtras = { attachments?: readonly MessageAttachment[] | undefined; peerSender?: PeerSenderMetadata | undefined };

export const peerMessageText = (text: string, sender: PeerSenderMetadata, sessionBoundary: string): string => {
  const label = sender.name === null ? sender.sessionId : `${sender.name} (${sender.sessionId})`;
  const header = `[Message from session ${label}, folder: ${sender.cwd}]`;
  const routing = `[End of message from session ${sender.sessionId}. Your normal text response is shown only to the local user and is not sent to that session. To reply to that session, call SendMessage with to="${sender.sessionId}".]`;
  if (!sender.tainted && sender.trusted) return `${header}\n${text}\n${routing}`;
  const fenced = fenceUntrusted(
    PEER_MESSAGE_TAG,
    { session_id: sender.sessionId, ...(sender.name === null ? {} : { name: sender.name }), folder: sender.cwd },
    text,
    sessionBoundary,
  );
  return `${header}\n${fenced}\n${routing}`;
};

export const includedShellTexts = (shell: readonly UserShellRecord[] | undefined, sessionBoundary: string): string[] =>
  (shell ?? []).filter((record) => record.include).map((record) => userShellText(record, sessionBoundary));

export const userMessageContent = (text: string, images: readonly ImageAttachment[] | undefined, extras: UserMessageExtras, sessionBoundary: string): ContentPart[] => [
  { type: 'input_text', text: extras.peerSender === undefined ? text : peerMessageText(text, extras.peerSender, sessionBoundary) },
  ...(extras.attachments ?? []).map((part): ContentPart => ({ type: 'input_text', text: attachmentText(part, sessionBoundary) })),
  ...(images ?? []).map((image): ContentPart => ({ type: 'input_image', image_url: imageDataUrl(image) })),
];
