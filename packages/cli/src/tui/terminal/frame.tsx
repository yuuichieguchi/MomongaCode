import { Box, Text, useApp, useStdout } from 'ink';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { WINDOW_TOO_SMALL } from './constants.ts';
import type { InkTerminal, ScreenRequest, TerminalState } from './layer.ts';
import { CLEAR_BEFORE_FIRST_FRAME } from './synchronized.ts';

export type FrameLayer = {
  subscribe(listener: () => void): () => void;
  state(): Pick<TerminalState, 'tooSmall'> & Partial<Pick<TerminalState, 'screen' | 'size'>>;
  subscribeScreen(listener: (request: ScreenRequest) => void): () => void;
  attachInk(ink: InkTerminal): () => void;
};

export const TerminalFrame = ({ layer, children }: { layer: FrameLayer; children: ReactNode }): ReactNode => {
  const { tooSmall, screen, size } = useSyncExternalStore(layer.subscribe, layer.state);
  const { stdout, write } = useStdout();
  const { suspendTerminal, waitUntilRenderFlush } = useApp();
  const isTty = 'isTTY' in stdout && stdout.isTTY === true;
  const drawnSize = useRef(size);
  useEffect(() => layer.attachInk({ suspendTerminal: () => suspendTerminal() }), [layer, suspendTerminal]);
  useEffect(
    () =>
      layer.subscribeScreen((request) => {
        if (request.type === 'redraw') write(isTty && layer.state().screen === 'fullscreen' ? CLEAR_BEFORE_FIRST_FRAME : '');
      }),
    [isTty, layer, write],
  );
  useEffect(() => {
    if (size === undefined) return undefined;
    const previous = drawnSize.current;
    drawnSize.current = size;
    if (!isTty || screen !== 'fullscreen' || previous === undefined || (previous.columns === size.columns && previous.rows === size.rows)) return undefined;
    let active = true;
    void waitUntilRenderFlush().then(() => {
      if (active) write(CLEAR_BEFORE_FIRST_FRAME);
    });
    return () => {
      active = false;
    };
  }, [isTty, screen, size?.columns, size?.rows, waitUntilRenderFlush, write]);
  return (
    <>
      <Box display={tooSmall ? 'none' : 'flex'} flexDirection="column">
        {children}
      </Box>
      {tooSmall ? <Text>{WINDOW_TOO_SMALL}</Text> : null}
    </>
  );
};
