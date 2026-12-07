import { create } from 'zustand';

/** Which part of the Broadcast page shows: the studio (default), live streaming, or the ATEM switcher. */
export type BroadcastView = 'studio' | 'live' | 'switcher';

export const useBroadcastView = create<{ view: BroadcastView; setView: (view: BroadcastView) => void }>((set) => ({
  view: 'studio',
  setView: (view) => set({ view }),
}));
