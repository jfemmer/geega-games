import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_PHOTO_BYTES } from "../components/sell/CollectionPhotoUpload";
import { uploadSellPhoto } from "./sellApi";
import { newLocalId, type SellPhoto } from "./sellTypes";

// Photos a seller picks in CollectionPhotoUpload, each uploaded straight away
// to the private sell-photos bucket under one random draft id
// (/api/sell/photo-uploads). The server later keeps only paths Storage
// confirms exist under that draft. Used by the partner request form and the
// add-photos page; previews' object URLs are freed when they're removed and
// when the component using this goes away.

const ACCEPTED_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export interface CollectionPhotos {
  photos: SellPhoto[];
  addPhotos: (files: File[]) => void;
  removePhoto: (localId: string) => void;
  retryPhoto: (localId: string) => void;
  /** Forget every photo (after a successful send). */
  clearPhotos: () => void;
  /** Storage paths of the photos that finished uploading. */
  uploadedPaths: string[];
  /** Photos still on their way up. */
  uploading: boolean;
  /** Photos that finished uploading, as a count. */
  uploadedCount: number;
}

export function useCollectionPhotos(draftId: string): CollectionPhotos {
  const [photos, setPhotos] = useState<SellPhoto[]>([]);

  const photosRef = useRef<SellPhoto[]>([]);
  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl)), []);

  const startUpload = useCallback(
    (photo: SellPhoto) => {
      setPhotos((prev) => prev.map((p) => (p.localId === photo.localId ? { ...p, status: "uploading" } : p)));
      uploadSellPhoto(draftId, photo)
        .then((path) =>
          setPhotos((prev) =>
            prev.map((p) => (p.localId === photo.localId ? { ...p, status: "uploaded", uploadedPath: path } : p)),
          ),
        )
        .catch((err: unknown) =>
          setPhotos((prev) =>
            prev.map((p) =>
              p.localId === photo.localId
                ? { ...p, status: "error", errorMessage: err instanceof Error ? err.message : "Upload failed" }
                : p,
            ),
          ),
        );
    },
    [draftId],
  );

  const addPhotos = useCallback(
    (files: File[]) => {
      const additions: SellPhoto[] = files.map((file) => {
        const problem = !ACCEPTED_PHOTO_TYPES.has(file.type)
          ? "Unsupported file type"
          : file.size > MAX_PHOTO_BYTES
            ? "File is larger than 15 MB"
            : null;
        return {
          localId: newLocalId(),
          file,
          previewUrl: URL.createObjectURL(file),
          status: problem ? "error" : "pending",
          errorMessage: problem ?? undefined,
          originalFilename: file.name,
          cardLocalId: null,
          side: null,
        };
      });
      setPhotos((prev) => [...prev, ...additions]);
      additions.filter((p) => p.status === "pending").forEach(startUpload);
    },
    [startUpload],
  );

  const removePhoto = useCallback((localId: string) => {
    setPhotos((prev) => {
      const found = prev.find((p) => p.localId === localId);
      if (found) URL.revokeObjectURL(found.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  }, []);

  const retryPhoto = useCallback(
    (localId: string) => {
      const photo = photosRef.current.find((p) => p.localId === localId);
      if (photo) startUpload(photo);
    },
    [startUpload],
  );

  const clearPhotos = useCallback(() => {
    photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setPhotos([]);
  }, []);

  const uploadedPaths = photos
    .filter((p) => p.status === "uploaded" && p.uploadedPath)
    .map((p) => p.uploadedPath as string);

  return {
    photos,
    addPhotos,
    removePhoto,
    retryPhoto,
    clearPhotos,
    uploadedPaths,
    uploading: photos.some((p) => p.status === "uploading" || p.status === "pending"),
    uploadedCount: uploadedPaths.length,
  };
}
