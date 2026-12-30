import { PROVIDER_ACCOUNT_ICON_MAX_EDGE, ProviderAccountIconDataUrl } from "@synara/contracts";
import { Schema } from "effect";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { settleAttempt } from "~/lib/settle";

import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";

const PNG_HEADER = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
const MAX_FILE_BYTES = 2_000_000;
const MAX_SOURCE_EDGE = 2_048;
const isProviderAccountIcon = Schema.is(ProviderAccountIconDataUrl);

async function prepareAccountIcon(file: File): Promise<string> {
  if (file.size < 24 || file.size > MAX_FILE_BYTES) throw new Error("Invalid PNG size");
  const header = await file.slice(0, 24).arrayBuffer();
  const bytes = new Uint8Array(header);
  if (!PNG_HEADER.every((expected, index) => bytes[index] === expected)) {
    throw new Error("Invalid PNG header");
  }
  const dimensions = new DataView(header);
  const width = dimensions.getUint32(16);
  const height = dimensions.getUint32(20);
  if (width === 0 || height === 0 || width > MAX_SOURCE_EDGE || height > MAX_SOURCE_EDGE) {
    throw new Error("Invalid PNG dimensions");
  }

  const canvas = document.createElement("canvas");
  const scale = Math.min(1, PROVIDER_ACCOUNT_ICON_MAX_EDGE / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("PNG conversion unavailable");

  const bitmap = await createImageBitmap(file);
  try {
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  const dataUrl = canvas.toDataURL("image/png");
  if (!isProviderAccountIcon(dataUrl)) throw new Error("PNG icon encoding failed");
  return dataUrl;
}

export function ProviderAccountIconControl({
  value,
  onChange,
}: {
  value?: string | undefined;
  onChange: (iconDataUrl: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const updateIcon = (file: File | null) => {
    setPending(true);
    void settleAttempt(
      async () => {
        const iconDataUrl = file
          ? await settleAttempt(
              () => prepareAccountIcon(file),
              () => {
                toastManager.add({
                  type: "error",
                  title: t("settings:providerAccountIconInvalid"),
                });
              },
            )
          : null;
        if (inputRef.current && iconDataUrl !== undefined) {
          await onChangeRef.current(iconDataUrl);
        }
      },
      () => {
        toastManager.add({ type: "error", title: t("settings:providerAccountIconSaveFailed") });
      },
      () => setPending(false),
    );
  };

  return (
    <div className="space-y-1">
      <span className="block text-ui-sm font-medium text-foreground">
        {t("settings:providerAccountIcon")}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="image/png,.png"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) updateIcon(file);
          }}
        />
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={pending}
          onClick={() => inputRef.current?.click()}
        >
          {t("settings:providerAccountIconUpload")}
        </Button>
        {value ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={pending}
            onClick={() => updateIcon(null)}
          >
            {t("settings:providerAccountIconRemove")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
