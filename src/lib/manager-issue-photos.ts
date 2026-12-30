import { randomUUID } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminClient>;

export const MANAGER_ISSUE_PHOTO_BUCKET = "manager-issue-photos";
export const MAX_ISSUE_PHOTO_BYTES = 5 * 1024 * 1024;
const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

export function isValidIssuePhoto(value: FormDataEntryValue | null): value is File {
  return (
    value instanceof File &&
    value.size > 0 &&
    value.size <= MAX_ISSUE_PHOTO_BYTES &&
    Object.hasOwn(EXTENSION_BY_TYPE, value.type)
  );
}

export async function uploadManagerIssuePhoto(
  admin: AdminClient,
  file: File,
  managerId: string,
  propertyId: string,
  issueId: string,
  side: "before" | "after"
) {
  const extension = EXTENSION_BY_TYPE[file.type];
  if (!extension) return { path: null, error: "Unsupported issue photo format." };

  const path = `${managerId}/${propertyId}/${issueId}/${side}-${randomUUID()}.${extension}`;
  const { error } = await admin.storage
    .from(MANAGER_ISSUE_PHOTO_BUCKET)
    .upload(path, await file.arrayBuffer(), {
      contentType: file.type,
      upsert: false,
    });
  return error ? { path: null, error: error.message } : { path, error: null };
}

export async function removeManagerIssuePhotos(
  admin: AdminClient,
  paths: string[]
) {
  if (paths.length === 0) return null;
  const { error } = await admin.storage
    .from(MANAGER_ISSUE_PHOTO_BUCKET)
    .remove(paths);
  return error;
}
