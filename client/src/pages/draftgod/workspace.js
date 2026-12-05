import { createContext, useContext } from 'react';

// Shared by every hero on the page: names, the plan, and the hero menu, drag and detail panel.
export const WorkspaceContext = createContext(null);
export const useWorkspace = () => useContext(WorkspaceContext);
export const DRAG_TYPE = 'application/x-lads-draft-hero';
