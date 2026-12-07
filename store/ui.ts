import { create } from 'zustand'

interface UIStore {
  menuOpen: boolean
  openMenu: () => void
  closeMenu: () => void
  toggleMenu: () => void
}

/** Deliberately not persisted: a reload should land you in the document,
 *  not in the menu you left open. */
export const useUIStore = create<UIStore>((set) => ({
  menuOpen: false,
  openMenu: () => set({ menuOpen: true }),
  closeMenu: () => set({ menuOpen: false }),
  toggleMenu: () => set((s) => ({ menuOpen: !s.menuOpen })),
}))
