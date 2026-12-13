/**
 * Must run before `@excalidraw/excalidraw` initializes: the package reads
 * `window.EXCALIDRAW_ASSET_PATH` at module load and otherwise fetches fonts
 * from esm.sh (SPEC §11 forbids remote assets). Import this module first.
 */
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

if (typeof window !== "undefined") {
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
}

export {};
