import { Camera, Captions, Clapperboard, Image as ImageIcon, MonitorPlay, MonitorSmartphone, Network, Palette, Smartphone, Type, PanelBottom, type LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';
import { studioImageName, type StudioLayer, type StudioLayerKind } from '../../shared/ndiStudio';

export const LAYER_ICONS: Record<StudioLayerKind, LucideIcon> = {
  camera: Camera,
  ndi: Network,
  phone: Smartphone,
  screen: MonitorSmartphone,
  presentation: MonitorPlay,
  lyrics: Type,
  captions: Captions,
  image: ImageIcon,
  video: Clapperboard,
  text: PanelBottom,
  color: Palette,
};

/** "MACHINE (Source Name)" -> { name: "Source Name", machine: "MACHINE" }. */
export function splitNdiName(full: string): { name: string; machine: string } {
  const match = /^(.*?)\s*\((.*)\)\s*$/.exec(full);
  return match ? { machine: match[1], name: match[2] } : { machine: '', name: full };
}

/** The app's own studio output must never be fed back into the studio scene. */
export function isOwnStudioSource(full: string): boolean {
  return splitNdiName(full).name === 'WPA Studio';
}
export function isOwnSource(full: string): boolean {
  return /^WPA (Program|Lyrics|Captions|Studio)$/.test(splitNdiName(full).name);
}

export function layerName(layer: StudioLayer, t: TFunction, cameras: MediaDeviceInfo[]): string {
  if (layer.label) return layer.label;
  if (layer.kind === 'camera') {
    if (layer.dshow) return layer.dshow;
    const device = cameras.find((d) => d.deviceId === layer.deviceId);
    return device?.label || t('ndiStudio.kind.camera');
  }
  if (layer.kind === 'phone') return layer.phone?.name || t('ndiStudio.kind.phone');
  if (layer.kind === 'screen') return (layer.android ? `${layer.android.name} · USB` : '') || layer.window?.name || t('ndiStudio.kind.screen');
  if (layer.kind === 'image' || layer.kind === 'video') return studioImageName(layer.src).replace(/\.[^.]+$/, '') || t(`ndiStudio.kind.${layer.kind}`);
  if (layer.kind === 'text') return layer.text?.title || layer.text?.subtitle || t('ndiStudio.kind.text');
  if (layer.kind === 'ndi') return layer.source ? splitNdiName(layer.source.name).name : t('ndiStudio.kind.ndi');
  return t(`ndiStudio.kind.${layer.kind}`);
}
