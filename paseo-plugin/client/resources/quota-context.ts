import { createContext } from 'react';
import type { QuotaReader } from './quota-reader';
export const QuotaContext = createContext<QuotaReader | undefined>(undefined);
