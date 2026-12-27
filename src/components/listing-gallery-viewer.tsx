"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  ZoomIn,
  ZoomOut,
  X,
} from "lucide-react";
import type { ListingMediaItem } from "@/types/property";

interface ListingGalleryViewerProps {
  media: ListingMediaItem[];
  title: string;
  displayMode: "photos" | "floorplan";
}

const ZOOM_LEVELS = [100, 150, 200] as const;

export function ListingGalleryViewer({
  media,
  title,
  displayMode,
}: ListingGalleryViewerProps) {
  const photos = useMemo(
    () => media.filter((item) => item.media_type === "photo"),
    [media]
  );
  const floorplans = useMemo(
    () => media.filter((item) => item.media_type === "floorplan"),
    [media]
  );
  const galleryMedia = useMemo(
    () =>
      media.filter(
        (item) =>
          item.media_type === "photo" || item.media_type === "floorplan"
      ),
    [media]
  );
  const displayedMedia = displayMode === "photos" ? photos : floorplans;
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zoomIndex, setZoomIndex] = useState(0);
  const touchStartX = useRef<number | null>(null);

  const selectedMedia = displayedMedia[selectedIndex] || displayedMedia[0];
  const lightboxMedia =
    lightboxIndex === null ? null : galleryMedia[lightboxIndex] || null;
  const isLightboxOpen = lightboxIndex !== null;
  const zoomLevel = ZOOM_LEVELS[zoomIndex];
  const zoomClass =
    zoomLevel === 100
      ? "scale-100"
      : zoomLevel === 150
      ? "scale-150"
      : "scale-200";
  const canZoomIn = zoomLevel < ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

  const openLightbox = (item: ListingMediaItem) => {
    const index = galleryMedia.findIndex((entry) => entry.id === item.id);
    if (index < 0) return;
    setZoomIndex(0);
    setLightboxIndex(index);
  };

  const navigateTo = useCallback(
    (index: number) => {
      if (galleryMedia.length === 0) return;
      const boundedIndex =
        ((index % galleryMedia.length) + galleryMedia.length) %
        galleryMedia.length;
      const target = galleryMedia[boundedIndex];
      const localIndex = displayedMedia.findIndex(
        (item) => item.id === target.id
      );
      if (localIndex >= 0) setSelectedIndex(localIndex);
      setLightboxIndex(boundedIndex);
      setZoomIndex(0);
    },
    [displayedMedia, galleryMedia]
  );

  const navigate = useCallback(
    (direction: -1 | 1) => {
      if (lightboxIndex === null) return;
      navigateTo(lightboxIndex + direction);
    },
    [lightboxIndex, navigateTo]
  );

  useEffect(() => {
    if (!isLightboxOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isLightboxOpen]);

  useEffect(() => {
    if (!isLightboxOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxIndex(null);
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        navigate(-1);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        navigate(1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isLightboxOpen, navigate]);

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const startX = touchStartX.current;
    const endX = event.changedTouches[0]?.clientX;
    touchStartX.current = null;
    if (startX === null || endX === undefined || zoomLevel !== 100) return;

    const distance = endX - startX;
    if (Math.abs(distance) < 60) return;
    navigate(distance > 0 ? -1 : 1);
  };

  if (!selectedMedia) return null;

  return (
    <div className="overflow-hidden rounded-b-2xl bg-card">
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted-surface">
        <button
          type="button"
          onClick={() => openLightbox(selectedMedia)}
          aria-label={`View ${selectedMedia.media_type === "floorplan" ? "floorplan" : "photo"} full screen`}
          className="h-full w-full cursor-zoom-in"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={selectedMedia.public_url}
            alt={
              selectedMedia.caption ||
              `${title} ${selectedMedia.media_type === "floorplan" ? "floorplan" : "photo"}`
            }
            className={`h-full w-full ${
              displayMode === "floorplan"
                ? "object-contain p-4"
                : "object-cover"
            }`}
          />
        </button>
        <button
          type="button"
          onClick={() => openLightbox(selectedMedia)}
          className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full border border-subtle bg-card/90 px-3 py-2 text-xs font-bold text-ink shadow-sm backdrop-blur-sm transition hover:border-emerald-brand hover:text-emerald-brand"
          aria-label="Open full-screen gallery"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Full Screen
        </button>
      </div>

      {displayedMedia.length > 1 && (
        <div className="flex gap-2 overflow-x-auto border-t border-subtle p-3">
          {displayedMedia.map((item, index) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSelectedIndex(index);
                openLightbox(item);
              }}
              className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                index === selectedIndex
                  ? "border-emerald-brand"
                  : "border-transparent opacity-70 hover:opacity-100"
              }`}
              aria-label={`Open ${item.media_type === "floorplan" ? "floorplan" : "photo"} ${index + 1} full screen`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.public_url}
                alt={item.caption || `${title} image ${index + 1}`}
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}

      {isLightboxOpen && lightboxMedia && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${title} image gallery`}
          className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
        >
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-subtle px-3 py-3 sm:px-5">
            <div className="min-w-0">
              <p className="text-sm font-bold">
                {(lightboxIndex ?? 0) + 1} / {galleryMedia.length}
                <span className="ml-2 font-semibold text-ink-muted">
                  {lightboxMedia.media_type === "floorplan"
                    ? "Floorplan"
                    : "Photo"}
                </span>
              </p>
              {lightboxMedia.caption && (
                <p className="mt-0.5 truncate text-xs text-ink-secondary">
                  {lightboxMedia.caption}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setZoomIndex((index) =>
                    index === ZOOM_LEVELS.length - 1 ? 0 : index + 1
                  )
                }
                aria-label={`Zoom ${canZoomIn ? "in" : "out"}; current zoom ${zoomLevel}%`}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-subtle bg-card px-3 text-xs font-bold text-ink transition hover:border-emerald-brand"
              >
                {canZoomIn ? (
                  <ZoomIn className="h-4 w-4" />
                ) : (
                  <ZoomOut className="h-4 w-4" />
                )}
                {zoomLevel}%
              </button>
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                aria-label="Close full-screen gallery"
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-subtle bg-card text-ink transition hover:border-emerald-brand"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
          </header>

          <div
            className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center overflow-hidden"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {galleryMedia.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => navigate(-1)}
                  aria-label="Previous image"
                  className="absolute left-2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-subtle bg-card/90 text-ink transition hover:border-emerald-brand sm:left-5"
                >
                  <ChevronLeft className="h-6 w-6" />
                </button>
                <button
                  type="button"
                  onClick={() => navigate(1)}
                  aria-label="Next image"
                  className="absolute right-2 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full border border-subtle bg-card/90 text-ink transition hover:border-emerald-brand sm:right-5"
                >
                  <ChevronRight className="h-6 w-6" />
                </button>
              </>
            )}

            <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={lightboxMedia.id}
                src={lightboxMedia.public_url}
                alt={
                  lightboxMedia.caption ||
                  `${title} ${
                    lightboxMedia.media_type === "floorplan"
                      ? "floorplan"
                      : "photo"
                  }`
                }
                className={`max-h-full max-w-full object-contain transition-transform duration-200 ${zoomClass}`}
              />
            </div>
          </div>

          <div className="flex shrink-0 gap-2 overflow-x-auto border-t border-subtle px-3 py-3 sm:px-5">
            {galleryMedia.map((item, index) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(index)}
                aria-label={`Show ${item.media_type === "floorplan" ? "floorplan" : "photo"} ${index + 1}`}
                aria-current={index === lightboxIndex ? "true" : undefined}
                className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                  index === lightboxIndex
                    ? "border-emerald-brand"
                    : "border-subtle opacity-70 hover:opacity-100"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.public_url}
                  alt={item.caption || `${title} image ${index + 1}`}
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
