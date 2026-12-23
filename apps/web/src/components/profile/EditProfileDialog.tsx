import { type ReactNode, useRef, useState } from "react";
import type { AccountProfileAvatarSource, AccountProfileSocialLinks } from "@synara/contracts";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { ColorPill } from "~/components/ThemePackEditor";
import { readProfileThemeAccent } from "~/hooks/useTheme";
import { Button } from "~/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "~/components/ui/input-group";
import { Switch } from "~/components/ui/switch";
import { CentralIcon } from "~/lib/central-icons";
import {
  accountErrorMessage,
  publicProfileDisplayUrl,
  readAccountErrorCode,
} from "~/lib/accountLogic";
import { ACCOUNT_BILLING_ENABLED } from "~/lib/accountBillingFlag";
import { useOpenSynaraPlan } from "../settings/BillingSettingsPanel";
import { cn } from "~/lib/utils";
import { normalizeHandle } from "@synara/profile-ui/formatting";
import { PROFILE_AVATAR_COLORS } from "./useProfileAvatarColor";
import { AvatarImageError, compressAvatarImage } from "./avatarImage";
import { ProfileAvatar } from "@synara/profile-ui/avatar";
import { SOCIAL_GLYPHS } from "@synara/profile-ui/social-icon";
import {
  SOCIAL_LINK_PLATFORMS,
  type SocialLinkPlatform,
  type SocialLinks,
  socialLinkLabel,
} from "@synara/shared/socialLinks";
import { parseSocialLinkDrafts, seedSocialLinkDrafts } from "./socialLinkDrafts";
import { t, useTranslation } from "~/i18n";

// The visible border keeps fields legible unfocused; the default --input border (~6%) reads as no box.
const fieldControlClassName = "h-9 rounded-xl border-border";
const dialogButtonClassName = "h-11 rounded-lg px-4";

interface EditProfileDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initials: string;
  readonly name: string;
  readonly handle: string;
  readonly avatarColor: string;
  readonly avatarImage: string | null;
  readonly ssoImage?: string | null | undefined;
  readonly accountProfile: {
    readonly handle: string;
    readonly public?: boolean | undefined;
    readonly avatarSource?: AccountProfileAvatarSource | undefined;
    readonly avatarUrl?: string | null | undefined;
    readonly socialLinks?: AccountProfileSocialLinks | null | undefined;
    readonly accentColor?: string | null | undefined;
  } | null;
  readonly onUploadPhoto?: ((dataUrl: string) => Promise<void>) | undefined;
  readonly onRemoveUploadedPhoto?: (() => Promise<void>) | undefined;
  readonly onSave: (next: {
    name: string;
    handle: string;
    avatarColor: string;
    avatarImage: string | null;
    isPublic?: boolean;
    avatarSource?: "sso" | "placeholder";
    socialLinks?: SocialLinks;
    accentColor?: string | null;
  }) => Promise<void>;
}

export function EditProfileDialog({
  open,
  onOpenChange,
  initials,
  name,
  handle,
  avatarColor,
  avatarImage,
  ssoImage,
  accountProfile,
  onUploadPhoto,
  onRemoveUploadedPhoto,
  onSave,
}: EditProfileDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup showCloseButton={false} className="sm:max-w-[500px]">
        {/* Draft state lives below DialogPopup, which unmounts on close, so each open re-seeds with no reset effect. */}
        <EditProfileDialogContent
          onOpenChange={onOpenChange}
          initials={initials}
          name={name}
          handle={handle}
          avatarColor={avatarColor}
          avatarImage={avatarImage}
          ssoImage={ssoImage}
          accountProfile={accountProfile}
          onUploadPhoto={onUploadPhoto}
          onRemoveUploadedPhoto={onRemoveUploadedPhoto}
          onSave={onSave}
        />
      </DialogPopup>
    </Dialog>
  );
}

function EditProfileDialogContent({
  onOpenChange,
  initials,
  name,
  handle,
  avatarColor,
  avatarImage,
  ssoImage,
  accountProfile,
  onUploadPhoto,
  onRemoveUploadedPhoto,
  onSave,
}: Omit<EditProfileDialogProps, "open">) {
  const { t } = useTranslation();

  const [draftName, setDraftName] = useState(name);
  const [draftHandle, setDraftHandle] = useState(() => handle.replace(/^@+/, ""));
  const [draftColor, setDraftColor] = useState(avatarColor);
  const [customAccent, setCustomAccent] = useState(accountProfile?.accentColor != null);
  const [draftAccent, setDraftAccent] = useState(
    accountProfile?.accentColor ?? readProfileThemeAccent().light,
  );
  const [draftImage, setDraftImage] = useState<string | null>(accountProfile ? null : avatarImage);
  const [draftPublic, setDraftPublic] = useState(accountProfile?.public === true);
  // "sso" and "placeholder" are drafts committed on Save; "uploaded" is only set by a completed upload.
  const [draftSource, setDraftSource] = useState<AccountProfileAvatarSource>(
    accountProfile?.avatarSource ?? "sso",
  );
  const [draftLinks, setDraftLinks] = useState<Record<SocialLinkPlatform, string>>(() =>
    seedSocialLinkDrafts(accountProfile?.socialLinks),
  );
  const [invalidLinks, setInvalidLinks] = useState<readonly SocialLinkPlatform[]>([]);
  const [showEditor, setShowEditor] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The exact server error for a refused public profile; See plans shows only while that error is on screen.
  const [planError, setPlanError] = useState<string | null>(null);
  const openPlan = useOpenSynaraPlan();
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const signedIn = accountProfile !== null;

  // The sso choice previews from me.image because avatarUrl may still point at an upload being drafted away from.
  const previewImage = signedIn
    ? draftSource === "placeholder"
      ? null
      : draftSource === "sso"
        ? (ssoImage ?? null)
        : (accountProfile.avatarUrl ?? null)
    : draftImage;

  const handlePickFile = (file: File | undefined) => {
    if (!file) {
      return Promise.resolve();
    }
    setError(null);
    setProcessing(true);
    return compressAvatarImage(file)
      .then((dataUrl) => {
        if (!signedIn) {
          setDraftImage(dataUrl);
          return;
        }
        // Bytes go to the account first, then the selection flips, so a failed upload leaves the previous choice intact.
        if (!onUploadPhoto) {
          throw new Error("Avatar upload is not wired for this dialog");
        }
        return onUploadPhoto(dataUrl).then(() => {
          setDraftSource("uploaded");
        });
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof AvatarImageError
            ? cause.message
            : signedIn
              ? accountErrorMessage(cause, "Could not upload that image. Try again.")
              : t("common:edit_couldNotProcessImage"),
        );
      })
      .finally(() => {
        setProcessing(false);
      });
  };

  const handleRemoveUploaded = () => {
    if (!onRemoveUploadedPhoto) {
      return Promise.resolve();
    }
    setError(null);
    setProcessing(true);
    return onRemoveUploadedPhoto()
      .then(() => {
        setDraftSource("sso");
      })
      .catch((cause: unknown) => {
        setError(accountErrorMessage(cause, "Could not remove the photo. Try again."));
      })
      .finally(() => {
        setProcessing(false);
      });
  };

  const handleSave = () => {
    if (accountProfile && !/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(draftHandle.toLowerCase())) {
      setError("Use 3–30 letters, numbers or hyphens. Start and end with a letter or number.");
      return Promise.resolve();
    }
    const links = accountProfile ? parseSocialLinkDrafts(draftLinks) : null;
    if (links && links.invalid.length > 0) {
      setInvalidLinks(links.invalid);
      setError(
        `That ${socialLinkLabel(links.invalid[0]!)} profile doesn’t look right. Use your username or a link to your profile.`,
      );
      return Promise.resolve();
    }
    setInvalidLinks([]);
    setSaving(true);
    setError(null);
    return onSave({
      name: draftName.trim(),
      handle: accountProfile ? `@${draftHandle.toLowerCase()}` : normalizeHandle(draftHandle),
      avatarColor: draftColor,
      avatarImage: draftImage,
      ...(accountProfile
        ? { isPublic: draftPublic, accentColor: customAccent ? draftAccent : null }
        : {}),
      // "uploaded" is never sent: the upload already claimed it server-side, and PUT /profile refuses it.
      ...(accountProfile && draftSource !== "uploaded" ? { avatarSource: draftSource } : {}),
      ...(links ? { socialLinks: links.usernames } : {}),
    })
      .then(() => {
        onOpenChange(false);
      })
      .catch((cause: unknown) => {
        const message = accountErrorMessage(cause, "Could not save your profile. Try again.");
        setPlanError(
          ACCOUNT_BILLING_ENABLED && readAccountErrorCode(cause) === "subscription_required"
            ? message
            : null,
        );
        setError(message);
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <>
      <DialogTitle className="px-4 pt-4 text-lg">{t("common:editProfile")}</DialogTitle>

      <div className="flex flex-col gap-4 px-4 pt-3">
        <div className="flex flex-col items-center gap-3">
          <div className="relative">
            <ProfileAvatar
              initials={initials}
              color={draftColor}
              image={previewImage}
              className="size-20"
              textClassName="text-2xl"
            />
            <button
              type="button"
              onClick={() => setShowEditor((value) => !value)}
              aria-label={t("common:edit_editAvatar")}
              className={cn(
                "absolute bottom-0 end-0 flex size-7 items-center justify-center rounded-full",
                "bg-black/45 text-white backdrop-blur-sm transition-colors hover:bg-black/60",
              )}
            >
              <CentralIcon name="pencil" className="size-3 opacity-100" />
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              void handlePickFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />

          {showEditor &&
            (signedIn ? (
              <AccountAvatarEditor
                draftSource={draftSource}
                hasSsoImage={ssoImage != null}
                hasUpload={draftSource === "uploaded"}
                processing={processing}
                draftColor={draftColor}
                onSelectSso={() => {
                  setError(null);
                  setDraftSource("sso");
                }}
                onSelectPlaceholder={() => {
                  setError(null);
                  setDraftSource("placeholder");
                }}
                onPickFile={() => fileInputRef.current?.click()}
                onRemoveUploaded={() => void handleRemoveUploaded()}
                onPickColor={setDraftColor}
              />
            ) : (
              <LocalAvatarEditor
                draftImage={draftImage}
                processing={processing}
                draftColor={draftColor}
                onPickFile={() => fileInputRef.current?.click()}
                onRemoveImage={() => {
                  setDraftImage(null);
                  setError(null);
                }}
                onPickColor={setDraftColor}
              />
            ))}

          {error && (
            <p className="text-center text-ui leading-snug text-destructive">
              {error}
              {planError !== null && planError === error ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="text-foreground underline underline-offset-2"
                    onClick={() => {
                      onOpenChange(false);
                      openPlan();
                    }}
                  >
                    {t("common:seePlans")}
                  </button>
                </>
              ) : null}
            </p>
          )}
        </div>

        <div className="divide-y divide-[color:var(--color-border)] overflow-hidden rounded-xl border border-[color:var(--color-border)]">
          <Field label={t("common:edit_displayName")}>
            <InputGroup className={fieldControlClassName}>
              <InputGroupInput
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                placeholder={t("common:edit_yourName")}
              />
            </InputGroup>
          </Field>
          <Field
            label={t("common:edit_username")}
            hint={
              accountProfile && draftHandle !== accountProfile.handle
                ? "Changing your handle changes your public link. The old link stops working."
                : undefined
            }
          >
            <InputGroup className={fieldControlClassName}>
              <InputGroupAddon>
                <InputGroupText>@</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                value={draftHandle}
                onChange={(event) =>
                  setDraftHandle(
                    event.target.value.replace(/^@+/, "").replace(/\s+/g, "").toLowerCase(),
                  )
                }
                placeholder={t("common:username")}
              />
            </InputGroup>
          </Field>
          {accountProfile && (
            <>
              <Field
                label={t("common:useThemeColor")}
                hint="Turn off to choose a color just for your profile."
              >
                <div className="flex justify-end">
                  <Switch
                    checked={!customAccent}
                    onCheckedChange={(follow) => setCustomAccent(!follow)}
                    aria-label={t("common:useThemeColor")}
                  />
                </div>
              </Field>
              {customAccent && (
                <Field label={t("common:profileColor")}>
                  <ColorPill
                    color={draftAccent}
                    onChange={setDraftAccent}
                    ariaLabel="Profile accent"
                    immediate
                  />
                </Field>
              )}
            </>
          )}
          {accountProfile && (
            <Field
              label={t("common:publicProfile")}
              hint={
                draftPublic
                  ? `Anyone can see your profile at ${publicProfileDisplayUrl(draftHandle)}, and it can appear in search engines.`
                  : "Only you can see your profile."
              }
            >
              <div className="flex justify-end">
                <Switch
                  checked={draftPublic}
                  onCheckedChange={setDraftPublic}
                  aria-label={t("common:publicProfile")}
                />
              </div>
            </Field>
          )}
        </div>

        {accountProfile && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3 px-1">
              <span className="text-ui-sm text-muted-foreground">{t("common:links")}</span>
              <span className="text-ui-xs text-muted-foreground">
                {t("common:optionalShownOnYourPublicProfile")}
              </span>
            </div>
            <div className="divide-y divide-[color:var(--color-border)] overflow-hidden rounded-xl border border-[color:var(--color-border)]">
              {SOCIAL_LINK_PLATFORMS.map((platform) => (
                <SocialLinkField
                  key={platform}
                  platform={platform}
                  value={draftLinks[platform]}
                  invalid={invalidLinks.includes(platform)}
                  onChange={(value) => {
                    setDraftLinks((current) => ({ ...current, [platform]: value }));
                    setInvalidLinks((current) => current.filter((entry) => entry !== platform));
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 px-4 pb-4 pt-4 sm:flex-row sm:justify-end">
        <DialogClose
          render={<Button variant="ghost" size="default" className={dialogButtonClassName} />}
        >
          {t("common:form_cancel")}
        </DialogClose>
        <Button
          variant="default"
          size="default"
          className={dialogButtonClassName}
          onClick={() => void handleSave()}
          disabled={processing || saving}
        >
          {saving ? t("common:saving3") : t("computer:form_save")}
        </Button>
      </div>
    </>
  );
}

function AccountAvatarEditor({
  draftSource,
  hasSsoImage,
  hasUpload,
  processing,
  draftColor,
  onSelectSso,
  onSelectPlaceholder,
  onPickFile,
  onRemoveUploaded,
  onPickColor,
}: {
  draftSource: AccountProfileAvatarSource;
  hasSsoImage: boolean;
  hasUpload: boolean;
  processing: boolean;
  draftColor: string;
  onSelectSso: () => void;
  onSelectPlaceholder: () => void;
  onPickFile: () => void;
  onRemoveUploaded: () => void;
  onPickColor: (color: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {hasSsoImage && (
          <AvatarChoiceButton selected={draftSource === "sso"} onClick={onSelectSso}>
            <CentralIcon name="circle-person" className="size-3.5" />
            {t("common:providerPicture")}
          </AvatarChoiceButton>
        )}
        <AvatarChoiceButton
          selected={draftSource === "uploaded"}
          disabled={processing}
          onClick={onPickFile}
        >
          <CentralIcon name="add-image" className="size-3.5" />
          {processing
            ? t("common:uploading")
            : hasUpload
              ? t("common:edit_replacePhoto")
              : t("common:edit_uploadPhoto")}
        </AvatarChoiceButton>
        <AvatarChoiceButton selected={draftSource === "placeholder"} onClick={onSelectPlaceholder}>
          <CentralIcon name="letter-a-circle" className="size-3.5" />
          {t("common:initials")}
        </AvatarChoiceButton>
        {hasUpload && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1.5 text-muted-foreground"
            disabled={processing}
            onClick={onRemoveUploaded}
          >
            <CentralIcon name="trash-can-simple" className="size-3.5" />
            {t("workspace:edit_remove")}
          </Button>
        )}
      </div>

      <ColorSwatches
        draftColor={draftColor}
        selectable={draftSource === "placeholder"}
        onPickColor={onPickColor}
      />

      {draftSource !== "placeholder" && (
        <p className="text-center text-ui-xs text-muted-foreground">
          {t("common:colorsApplyToTheInitialsAvatar")}
        </p>
      )}
    </div>
  );
}

function LocalAvatarEditor({
  draftImage,
  processing,
  draftColor,
  onPickFile,
  onRemoveImage,
  onPickColor,
}: {
  draftImage: string | null;
  processing: boolean;
  draftColor: string;
  onPickFile: () => void;
  onRemoveImage: () => void;
  onPickColor: (color: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="gap-1.5"
          disabled={processing}
          onClick={onPickFile}
        >
          <CentralIcon name="add-image" className="size-3.5" />
          {processing
            ? t("common:processing")
            : draftImage
              ? t("common:edit_replacePhoto")
              : t("common:edit_uploadPhoto")}
        </Button>
        {draftImage && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1.5 text-muted-foreground"
            onClick={onRemoveImage}
          >
            <CentralIcon name="trash-can-simple" className="size-3.5" />
            {t("workspace:edit_remove")}
          </Button>
        )}
      </div>

      <ColorSwatches
        draftColor={draftColor}
        selectable={draftImage === null}
        onPickColor={onPickColor}
      />

      {draftImage && (
        <p className="text-center text-ui-xs text-muted-foreground">
          {t("common:colorsApplyWhenNoPhotoIsSet")}
        </p>
      )}
    </div>
  );
}

function AvatarChoiceButton({
  selected,
  disabled,
  onClick,
  children,
}: {
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={disabled}
      aria-pressed={selected}
      className={cn("gap-1.5", selected && "border-foreground/60 bg-accent")}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function ColorSwatches({
  draftColor,
  selectable,
  onPickColor,
}: {
  draftColor: string;
  selectable: boolean;
  onPickColor: (color: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex items-center justify-center gap-2">
      {PROFILE_AVATAR_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          onClick={() => onPickColor(color)}
          aria-label={t("common:use2", { value0: color })}
          className={cn(
            "size-5 rounded-full transition-transform hover:scale-110",
            selectable &&
              draftColor === color &&
              "ring-2 ring-foreground/70 ring-offset-2 ring-offset-popover",
          )}
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <span className="shrink-0 text-ui-sm text-muted-foreground">{label}</span>
        <div className="w-56 shrink-0">{children}</div>
      </div>
      {hint && <p className="text-ui-xs leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SocialLinkField({
  platform,
  value,
  invalid,
  onChange,
}: {
  platform: SocialLinkPlatform;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const Glyph = SOCIAL_GLYPHS[platform];
  const label = socialLinkLabel(platform);
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
      <span className="flex shrink-0 items-center gap-2 text-ui-sm text-muted-foreground">
        <Glyph aria-hidden className="size-4" />
        {label}
      </span>
      <div className="w-56 shrink-0">
        <InputGroup className={fieldControlClassName}>
          <InputGroupInput
            value={value}
            aria-label={t("common:labelUsername", { label })}
            aria-invalid={invalid || undefined}
            onChange={(event) => onChange(event.target.value)}
            placeholder={
              platform === "linkedin" || platform === "github"
                ? t("common:username2")
                : t("common:username3")
            }
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </InputGroup>
      </div>
    </div>
  );
}
