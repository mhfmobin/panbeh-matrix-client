import { Capacitor, registerPlugin } from "@capacitor/core";
import type { GalleryState } from "./logic.ts";

export type { GalleryState } from "./logic.ts";

/** One photo or video of the phone's library. `date` is in seconds (MediaStore DATE_ADDED). Page with `before = last.date, beforeId = last.id`. */
export type GalleryItem = { id: string; kind: "image" | "video"; mime: string; date: number; w: number; h: number; duration?: number; name: string };
export type GalleryAlbum = { id: string; name: string; count: number; cover: string };

type MediaPlugin = {
  status(): Promise<{ state: GalleryState }>;
  request(): Promise<{ state: GalleryState }>;
  albums(): Promise<{ albums: GalleryAlbum[] }>;
  list(o: { album?: string; before?: number; beforeId?: string; limit: number }): Promise<{ items: GalleryItem[] }>;
  openSettings(): Promise<void>;
  pickMore(): Promise<{ state: GalleryState }>;
};

/** The in-app gallery only exists in the phone apps (MediaPlugin.java, MediaPlugin.swift); the web build uses the file picker. */
// native.ts' isNative && !isHeadless, spelled out: importing native.ts from here made an import cycle (native -> Settings -> Composer -> gallery) that read isNative too early
const service = !!(window as unknown as { PanbehAndroid?: unknown }).PanbehAndroid;
export const hasGallery = (service || Capacitor.isNativePlatform()) && !(service && new URLSearchParams(location.search).has("headless"));

const plugin = registerPlugin<MediaPlugin>("Media");
const no = () => Promise.reject(new Error("no gallery"));

export const galleryStatus = (): Promise<GalleryState> => (hasGallery ? plugin.status().then((r) => r.state) : no());
export const galleryRequest = (): Promise<GalleryState> => (hasGallery ? plugin.request().then((r) => r.state) : no());
export const galleryAlbums = (): Promise<GalleryAlbum[]> => (hasGallery ? plugin.albums().then((r) => r.albums) : no());
export const galleryList = (o: { album?: string; before?: number; beforeId?: string; limit: number }): Promise<GalleryItem[]> =>
  hasGallery ? plugin.list(o).then((r) => r.items) : no();
export const galleryOpenSettings = (): Promise<void> => (hasGallery ? plugin.openSettings() : no());
export const galleryPickMore = (): Promise<GalleryState> => (hasGallery ? plugin.pickMore().then((r) => r.state) : no());

/** Served by MainActivity's WebViewClient from MediaStore, on iOS by MediaHandler from the photo library (same origin, so <img> just works). */
export const thumbUrl = (id: string, px: number): string => `/_media/thumb/${id}?s=${px}`;

export async function fileOf(item: GalleryItem): Promise<File> {
  const r = await fetch(`/_media/file/${item.id}`);
  if (!r.ok) throw new Error(`gallery file ${r.status}`);
  return new File([await r.blob()], item.name, { type: item.mime, lastModified: item.date * 1000 });
}
