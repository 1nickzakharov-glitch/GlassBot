// This channel only forwards presentation state. Pairing credentials stay in AppKit.
type SidebarState = { view: string; dark: boolean; pending: number; unread: number };
type MacHost = { postMessage(message: SidebarState | "pair"): void };
const native = globalThis as unknown as {
  webkit?: { messageHandlers?: { glassSidebar?: MacHost } };
  glassPairing?: boolean;
};
export const mac = native.webkit?.messageHandlers?.glassSidebar;
export const canPair = !!mac && !!native.glassPairing;
