import { createContext } from 'react';
import type { FillName } from './theme.ts';

export const OnSurface = createContext<FillName | undefined>(undefined);
