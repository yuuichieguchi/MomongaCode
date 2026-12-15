export const formatWebUiBanner = (info: {
  readonly tokenizedUrl: string;
  readonly lan: boolean;
  readonly tokenizedLanUrls: readonly string[];
  readonly qr?: string;
}): string => {
  const lines = [
    'MomongaCode Web UI is listening:',
    `  Local: ${info.tokenizedUrl}`,
    ...(info.lan
      ? info.tokenizedLanUrls.length > 0
        ? [
            ...info.tokenizedLanUrls.map((url) => `  LAN:   ${url}`),
            ...(info.qr === undefined ? [] : ['', info.qr]),
          ]
        : ['  LAN:   0.0.0.0 (no non-loopback IPv4 interface detected)']
      : []),
    'Press Ctrl+C to stop.',
  ];
  return lines.join('\n');
};
