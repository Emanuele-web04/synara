// Shared route names keep browser uploads and server handlers on the same protocol surface.
export const ATTACHMENT_UPLOAD_ROUTE_PATH = "/api/attachments/upload" as const;
export const ATTACHMENT_CANCEL_ROUTE_PATH = "/api/attachments/cancel" as const;
export const ATTACHMENT_THUMBNAIL_ROUTE_PATH = "/api/attachments/thumbnail" as const;
export const VOICE_TRANSCRIPTION_UPLOAD_ROUTE_PATH = "/api/voice/transcribe" as const;
export const ON_DEVICE_VOICE_UPLOAD_ROUTE_PATH = "/api/voice/transcribe-on-device" as const;
export const LIBRARY_UPLOAD_ROUTE_PATH = "/api/library/upload" as const;
