import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  buildPreviewMap,
  PREVIEW_MAP_PATH,
  type PreviewMapData,
} from "./PreviewMap";

let pending: Promise<PreviewMapData> | undefined;

/** Fetch the preview map's terrain (once per page) from the assets. */
export function loadPreviewMap(): Promise<PreviewMapData> {
  pending ??= (async () => {
    const response = await fetch(assetUrl(PREVIEW_MAP_PATH));
    if (!response.ok) {
      throw new Error(`Preview map: HTTP ${response.status}`);
    }
    return buildPreviewMap(new Uint8Array(await response.arrayBuffer()));
  })();
  pending.catch(() => {
    pending = undefined; // let a later open retry
  });
  return pending;
}
