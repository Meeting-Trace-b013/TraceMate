import { createContext } from 'react';

/** Where the open page's shortcuts go: the white strip of the sidebar. */
export const PageStripContext = createContext<HTMLElement | null>(null);
