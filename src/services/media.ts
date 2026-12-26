import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import { num, obj, str } from "../core/parsers.ts";
import type { UploadMediaCategory, UploadMediaOptions, XUploadedMedia } from "../types/social.ts";

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB

function inferCategory(mimeType: string): UploadMediaCategory {
  if (mimeType === "image/gif") return "tweet_gif";
  if (mimeType.startsWith("video/")) return "tweet_video";
  return "tweet_image";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class MediaService {
  constructor(private readonly http: XHttpEngine) {}

  async upload(data: Uint8Array, opts: UploadMediaOptions): Promise<XUploadedMedia> {
    if (data.byteLength === 0) {
      throw new XApiError("INVALID_INPUT", "Media payload cannot be empty");
    }
    const mimeType = opts.mimeType.trim();
    if (!mimeType.includes("/")) {
      throw new XApiError("INVALID_INPUT", `Invalid MIME type: ${opts.mimeType}`);
    }
    const category = opts.category ?? inferCategory(mimeType);
    const chunkSize = Math.max(256 * 1024, Math.min(5 * 1024 * 1024, opts.chunkSizeBytes ?? DEFAULT_CHUNK_BYTES));

    // 1. INIT
    const initRes = await this.http.rest("POST", "/i/media/upload.json", {
      host: "upload.x.com",
      query: {
        command: "INIT",
        total_bytes: String(data.byteLength),
        media_type: mimeType,
        media_category: category,
      },
      skipTid: true,
    });
    const initObj = obj(initRes);
    const mediaId = str(initObj?.media_id_string) ?? str(initObj?.media_id);
    if (!mediaId) {
      throw new XApiError("MEDIA_UPLOAD_FAILED", "Media INIT did not return media_id_string");
    }

    // 2. APPEND chunks
    let segmentIndex = 0;
    for (let offset = 0; offset < data.byteLength; offset += chunkSize) {
      const slice = data.subarray(offset, Math.min(data.byteLength, offset + chunkSize));
      const chunkBytes = new Uint8Array(slice);
      const formData = new FormData();
      formData.append("media", new Blob([chunkBytes], { type: mimeType }), `chunk-${segmentIndex}`);
      await this.http.rest("POST", "/i/media/upload.json", {
        host: "upload.x.com",
        query: {
          command: "APPEND",
          media_id: mediaId,
          segment_index: String(segmentIndex),
        },
        formData,
        skipTid: true,
      });
      segmentIndex++;
    }

    // 3. FINALIZE
    const finRes = await this.http.rest("POST", "/i/media/upload.json", {
      host: "upload.x.com",
      query: {
        command: "FINALIZE",
        media_id: mediaId,
      },
      skipTid: true,
    });
    const finObj = obj(finRes);
    let processingInfo = obj(finObj?.processing_info);
    let processingState: "succeeded" | "none" = processingInfo ? "succeeded" : "none";

    // 4. Poll STATUS for async video/GIF transcoding
    if (processingInfo) {
      const maxPolls = opts.maxPollAttempts ?? 30;
      let attempts = 0;
      while (processingInfo && (processingInfo.state === "pending" || processingInfo.state === "in_progress")) {
        if (++attempts > maxPolls) {
          throw new XApiError("MEDIA_UPLOAD_FAILED", "Media processing timed out");
        }
        const waitSecs = num(processingInfo.check_after_secs);
        const waitMs = opts.pollIntervalMs ?? Math.max(500, (waitSecs ?? 2) * 1000);
        await sleep(waitMs);
        const statusRes = await this.http.rest("GET", "/i/media/upload.json", {
          host: "upload.x.com",
          query: {
            command: "STATUS",
            media_id: mediaId,
          },
          skipTid: true,
        });
        processingInfo = obj(obj(statusRes)?.processing_info);
      }
      if (processingInfo?.state === "failed") {
        const errMsg = str(obj(processingInfo.error)?.message) ?? "transcoding failed";
        throw new XApiError("MEDIA_UPLOAD_FAILED", `Media processing failed: ${errMsg}`);
      }
      processingState = "succeeded";
    }

    if (opts.altText?.trim()) {
      await this.setAltText(mediaId, opts.altText.trim());
    }

    return {
      mediaId,
      mediaKey: str(finObj?.media_key),
      size: num(finObj?.size) ?? data.byteLength,
      expiresAfterSecs: num(finObj?.expires_after_secs) ?? num(initObj?.expires_after_secs),
      mimeType,
      processingState,
    };
  }

  async setAltText(mediaId: string, altText: string): Promise<void> {
    if (!/^\d{1,25}$/.test(mediaId.trim())) {
      throw new XApiError("INVALID_INPUT", `Invalid mediaId: ${mediaId}`);
    }
    await this.http.rest("POST", "/1.1/media/metadata/create.json", {
      json: {
        media_id: mediaId.trim(),
        alt_text: { text: altText.slice(0, 1000) },
      },
    });
  }
}
