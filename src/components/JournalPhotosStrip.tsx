import { useCallback, useEffect, useState } from "react";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImagePlus,
  Loader2,
  MapPin,
  Play,
  RefreshCw,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import { useI18n } from "../i18n";
import type {
  AddAttachmentInput,
  AttachmentMeta,
  ImmichDayPhotosResponse,
  ImmichPhotoItem,
} from "../types";
import { primeInlineImageCache } from "./editorNodes";
import { ModalDialog } from "./ModalDialog";

const dayPhotosCache = new Map<string, ImmichDayPhotosResponse>();
const thumbDataUrlCache = new Map<string, string>();
const previewDataUrlCache = new Map<string, string>();
const COLLAPSED_STORAGE_KEY = "seshat_immich_strip_collapsed";

function loadCollapsedPref(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function buildLocalDayIsoRange(dayKey: string): { from?: string; to?: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!m) return {};
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const start = new Date(year, month, day, 0, 0, 0, 0);
  const end = new Date(year, month, day, 23, 59, 59, 999);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return {};
  return { from: start.toISOString(), to: end.toISOString() };
}

function ImmichThumbImage({ photo }: { photo: ImmichPhotoItem }) {
  const isTauri = isTauriRuntime();
  const [src, setSrc] = useState<string | null>(() => {
    if (!isTauri) return api.getWebImmichAssetUrl(photo.id, "thumbnail");
    return thumbDataUrlCache.get(photo.id) ?? null;
  });

  useEffect(() => {
    if (!isTauri) {
      setSrc(api.getWebImmichAssetUrl(photo.id, "thumbnail"));
      return;
    }
    const cached = thumbDataUrlCache.get(photo.id);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    api
      .getImmichAssetData(photo.id, "thumbnail")
      .then((res) => {
        const url = `data:${res.mimeType};base64,${res.dataBase64}`;
        thumbDataUrlCache.set(photo.id, url);
        if (!cancelled) setSrc(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [photo.id, isTauri]);

  if (!src) {
    return (
      <div className="immich-thumb-placeholder">
        <Loader2 size={14} className="spin" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={photo.originalFileName}
      loading="lazy"
      decoding="async"
      className="immich-thumb-img"
    />
  );
}

interface JournalPhotosStripProps {
  dayKey: string;
  entityId: string;
  layout?: "strip" | "grid";
  onAddAttachment?: (input: AddAttachmentInput) => Promise<AttachmentMeta>;
  onInsertInlineImage?: (meta: AttachmentMeta, caption?: string) => void;
  onPhotosLoaded?: (count: number, configured: boolean) => void;
}

/**
 * Lightweight metadata hook for showing the Immich day photo count badge on the Journal "Fotos" tab
 * without downloading any thumbnail images until the user actually opens the Fotos tab.
 */
export function useImmichDayPhotoMeta(dayKey: string | null): {
  configured: boolean;
  count: number;
  loading: boolean;
} {
  const [data, setData] = useState<ImmichDayPhotosResponse | null>(() =>
    dayKey ? dayPhotosCache.get(dayKey) ?? null : null,
  );
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (force = false) => {
      if (!dayKey) {
        setData(null);
        return;
      }
      if (!force && dayPhotosCache.has(dayKey)) {
        setData(dayPhotosCache.get(dayKey)!);
        return;
      }
      setLoading(true);
      try {
        const res = await api.getImmichDayPhotos(dayKey, buildLocalDayIsoRange(dayKey));
        dayPhotosCache.set(dayKey, res);
        setData(res);
      } catch {
        // stay silent when offline
      } finally {
        setLoading(false);
      }
    },
    [dayKey],
  );

  useEffect(() => {
    load(false).catch(() => {});
  }, [load]);

  useEffect(() => {
    const onSettingsChanged = () => {
      dayPhotosCache.clear();
      load(true).catch(() => {});
    };
    window.addEventListener("seshat:immich-settings-changed", onSettingsChanged);
    return () => window.removeEventListener("seshat:immich-settings-changed", onSettingsChanged);
  }, [load]);

  return {
    configured: Boolean(data?.configured),
    count: data?.photos.length ?? 0,
    loading,
  };
}

export function JournalPhotosStrip({
  dayKey,
  entityId,
  layout = "strip",
  onAddAttachment,
  onInsertInlineImage,
  onPhotosLoaded,
}: JournalPhotosStripProps) {
  const { tx } = useI18n();
  const [data, setData] = useState<ImmichDayPhotosResponse | null>(
    () => dayPhotosCache.get(dayKey) ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(loadCollapsedPref);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [lightboxLoading, setLightboxLoading] = useState(false);
  const [insertingId, setInsertingId] = useState<string | null>(null);
  const [insertedIds, setInsertedIds] = useState<Set<string>>(() => new Set());
  const [insertError, setInsertError] = useState<string | null>(null);

  const fetchDay = useCallback(
    async (forceRefresh = false) => {
      if (!forceRefresh && dayPhotosCache.has(dayKey)) {
        setData(dayPhotosCache.get(dayKey)!);
        return;
      }
      setLoading(true);
      try {
        const res = await api.getImmichDayPhotos(dayKey, buildLocalDayIsoRange(dayKey));
        dayPhotosCache.set(dayKey, res);
        setData(res);
        onPhotosLoaded?.(res.photos.length, res.configured);
      } catch {
        // Stay unobtrusive when Immich is temporarily unreachable or offline
      } finally {
        setLoading(false);
      }
    },
    [dayKey],
  );

  useEffect(() => {
    setLightboxIdx(null);
    setInsertError(null);
    fetchDay(false).catch(() => {});
  }, [fetchDay]);

  useEffect(() => {
    const onSettingsChanged = () => {
      dayPhotosCache.clear();
      fetchDay(true).catch(() => {});
    };
    window.addEventListener("seshat:immich-settings-changed", onSettingsChanged);
    return () => window.removeEventListener("seshat:immich-settings-changed", onSettingsChanged);
  }, [fetchDay]);

  const photos = data?.photos ?? [];
  const activePhoto = lightboxIdx !== null ? photos[lightboxIdx] ?? null : null;

  // Load high-resolution preview when lightbox opens or navigates
  useEffect(() => {
    if (!activePhoto) {
      setLightboxSrc(null);
      setLightboxLoading(false);
      return;
    }
    setInsertError(null);
    if (!isTauriRuntime()) {
      setLightboxSrc(api.getWebImmichAssetUrl(activePhoto.id, "preview"));
      setLightboxLoading(false);
      return;
    }
    const cached = previewDataUrlCache.get(activePhoto.id);
    if (cached) {
      setLightboxSrc(cached);
      setLightboxLoading(false);
      return;
    }
    let cancelled = false;
    setLightboxSrc(thumbDataUrlCache.get(activePhoto.id) ?? null);
    setLightboxLoading(true);
    api
      .getImmichAssetData(activePhoto.id, "preview")
      .then((res) => {
        const url = `data:${res.mimeType};base64,${res.dataBase64}`;
        previewDataUrlCache.set(activePhoto.id, url);
        if (!cancelled) setLightboxSrc(url);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLightboxLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activePhoto]);

  // Keyboard navigation inside lightbox
  useEffect(() => {
    if (lightboxIdx === null || photos.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setLightboxIdx((prev) => (prev === null ? null : (prev - 1 + photos.length) % photos.length));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setLightboxIdx((prev) => (prev === null ? null : (prev + 1) % photos.length));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxIdx, photos.length]);

  const handleInsertIntoJournal = async (photo: ImmichPhotoItem) => {
    if (!onAddAttachment || insertingId) return;
    setInsertingId(photo.id);
    setInsertError(null);
    try {
      const asset = await api.getImmichAssetData(photo.id, "preview");
      const ext = asset.mimeType.includes("png")
        ? "png"
        : asset.mimeType.includes("webp")
          ? "webp"
          : "jpg";
      const baseName = photo.originalFileName.replace(/\.[^.]+$/, "") || `immich-${photo.id.slice(0, 8)}`;
      const filename = `${baseName}.${ext}`;
      const meta = await onAddAttachment({
        entityId,
        filename,
        mimeType: asset.mimeType || "image/jpeg",
        dataBase64: asset.dataBase64,
      });
      primeInlineImageCache(meta.id, `data:${meta.mimeType};base64,${asset.dataBase64}`);
      const locationPart = [photo.city, photo.country].filter(Boolean).join(", ");
      const caption = [photo.localTime, locationPart].filter(Boolean).join(" · ");
      onInsertInlineImage?.(meta, caption);
      setInsertedIds((prev) => new Set(prev).add(photo.id));
    } catch (err) {
      setInsertError(err instanceof Error ? err.message : String(err));
    } finally {
      setInsertingId(null);
    }
  };

  // Unobtrusive in strip mode; in dedicated tab grid mode show empty state when configured
  if (!data || !data.configured) {
    return null;
  }
  if (layout !== "grid" && photos.length === 0) {
    return null;
  }

  const isGrid = layout === "grid";
  const isCollapsed = isGrid ? false : collapsed;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  return (
    <section
      className={isGrid ? "immich-day-strip immich-day-grid-panel" : "immich-day-strip"}
      data-collapsed={isCollapsed ? "true" : "false"}
      aria-label={tx("Immich-Fotos dieses Tages", "Immich photos from this day")}
    >
      <div className="immich-day-strip-head">
        {isGrid ? (
          <div className="immich-day-strip-toggle" style={{ cursor: "default" }}>
            <Camera size={15} />
            <span>
              {photos.length === 0
                ? tx("Keine Fotos von diesem Tag (Immich)", "No photos from this day (Immich)")
                : photos.length === 1
                  ? tx("1 Foto von diesem Tag (Immich)", "1 photo from this day (Immich)")
                  : tx(
                      `${photos.length} Fotos von diesem Tag (Immich)`,
                      `${photos.length} photos from this day (Immich)`,
                    )}
            </span>
          </div>
        ) : (
          <button
            type="button"
            className="immich-day-strip-toggle"
            onClick={toggleCollapsed}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            <Camera size={14} />
            <span>
              {photos.length === 1
                ? tx("1 Foto von diesem Tag (Immich)", "1 photo from this day (Immich)")
                : tx(
                    `${photos.length} Fotos von diesem Tag (Immich)`,
                    `${photos.length} photos from this day (Immich)`,
                  )}
            </span>
          </button>
        )}

        <div className="immich-day-strip-actions">
          <button
            type="button"
            className="icon-btn"
            disabled={loading}
            onClick={() => fetchDay(true).catch(() => {})}
            title={tx("Tagesfotos neu laden", "Reload day photos")}
            aria-label={tx("Tagesfotos neu laden", "Reload day photos")}
          >
            <RefreshCw size={13} className={loading ? "spin" : undefined} />
          </button>
          {data.publicUrl && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => api.openExternalUrl(`${data.publicUrl}/photos`).catch(() => {})}
              title={tx("Immich öffnen", "Open Immich")}
            >
              <span>Immich</span>
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      </div>

      {!isCollapsed && (
        photos.length === 0 ? (
          <div className="empty-state" style={{ padding: "1.5rem 1rem" }}>
            {tx(
              "Für diesen Tag wurden in Immich keine Aufnahmen gefunden.",
              "No photos or videos found in Immich for this day.",
            )}
          </div>
        ) : (
        <div className={isGrid ? "immich-thumb-grid" : "immich-thumb-scroller"}>
          {photos.map((photo, idx) => (
            <button
              key={photo.id}
              type="button"
              className="immich-thumb-card"
              onClick={() => setLightboxIdx(idx)}
              title={`${photo.originalFileName}${photo.localTime ? ` · ${photo.localTime}` : ""}${photo.city ? ` · ${photo.city}` : ""}`}
            >
              <ImmichThumbImage photo={photo} />
              {photo.mediaType === "VIDEO" && (
                <span className="immich-thumb-video-badge">
                  <Play size={10} fill="currentColor" />
                  {photo.duration ?? "Video"}
                </span>
              )}
              {photo.localTime && (
                <span className="immich-thumb-time-badge">{photo.localTime}</span>
              )}
            </button>
          ))}
        </div>
        )
      )}

      <ModalDialog
        open={Boolean(activePhoto)}
        onClose={() => setLightboxIdx(null)}
        title={
          activePhoto
            ? `${dayKey}${activePhoto.localTime ? ` · ${activePhoto.localTime}` : ""} (${(lightboxIdx ?? 0) + 1} / ${photos.length})`
            : ""
        }
        className="immich-lightbox-dialog"
      >
        {activePhoto && (
          <div className="dialog-body immich-lightbox-body">
            <div className="immich-lightbox-stage">
              {photos.length > 1 && (
                <button
                  type="button"
                  className="immich-lightbox-nav immich-lightbox-prev"
                  onClick={() =>
                    setLightboxIdx((prev) =>
                      prev === null ? null : (prev - 1 + photos.length) % photos.length,
                    )
                  }
                  aria-label={tx("Vorheriges Foto", "Previous photo")}
                >
                  <ChevronLeft size={20} />
                </button>
              )}

              {lightboxSrc ? (
                <img
                  src={lightboxSrc}
                  alt={activePhoto.originalFileName}
                  className="immich-lightbox-img"
                />
              ) : (
                <div className="immich-lightbox-loading">
                  <Loader2 size={24} className="spin" />
                </div>
              )}

              {lightboxLoading && (
                <span className="immich-lightbox-spinner" aria-hidden="true">
                  <Loader2 size={14} className="spin" />
                </span>
              )}

              {photos.length > 1 && (
                <button
                  type="button"
                  className="immich-lightbox-nav immich-lightbox-next"
                  onClick={() =>
                    setLightboxIdx((prev) =>
                      prev === null ? null : (prev + 1) % photos.length,
                    )
                  }
                  aria-label={tx("Nächstes Foto", "Next photo")}
                >
                  <ChevronRight size={20} />
                </button>
              )}
            </div>

            <div className="immich-lightbox-meta">
              <span className="immich-lightbox-filename">{activePhoto.originalFileName}</span>
              {(activePhoto.city || activePhoto.country) && (
                <span className="immich-lightbox-loc">
                  <MapPin size={12} />
                  {[activePhoto.city, activePhoto.country].filter(Boolean).join(", ")}
                </span>
              )}
              {activePhoto.mediaType === "VIDEO" && (
                <span className="mode-badge">
                  Video{activePhoto.duration ? ` · ${activePhoto.duration}` : ""}
                </span>
              )}
            </div>

            {activePhoto.description && (
              <div className="immich-lightbox-desc">{activePhoto.description}</div>
            )}

            {insertError && <div className="bday-cal-error">{insertError}</div>}

            <div className="immich-lightbox-actions">
              {onAddAttachment && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={insertingId === activePhoto.id}
                  onClick={() => handleInsertIntoJournal(activePhoto).catch(() => {})}
                >
                  {insertingId === activePhoto.id ? (
                    <Loader2 size={14} className="spin" />
                  ) : insertedIds.has(activePhoto.id) ? (
                    <Check size={14} />
                  ) : (
                    <ImagePlus size={14} />
                  )}
                  <span>
                    {insertingId === activePhoto.id
                      ? tx("Füge ein…", "Inserting…")
                      : insertedIds.has(activePhoto.id)
                        ? tx("Ins Journal eingefügt ✓", "Inserted into journal ✓")
                        : tx("Ins Journal einfügen", "Insert into journal")}
                  </span>
                </button>
              )}

              {activePhoto.webUrl && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => api.openExternalUrl(activePhoto.webUrl).catch(() => {})}
                >
                  <ExternalLink size={14} />
                  <span>{tx("In Immich öffnen", "Open in Immich")}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
