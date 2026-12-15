import type { AccountProfile, UpdatableAvatarSource } from "@synara/contracts";
import { deriveInitials } from "@synara/profile-ui/formatting";
import { useAccount } from "~/hooks/useAccount";
import { avatarDataUrlToUpload } from "./avatarImage";
import { useProfileAvatarColor } from "./useProfileAvatarColor";
import { useProfileAvatarImage } from "./useProfileAvatarImage";
import { useProfileHandle } from "./useProfileHandle";
import { useProfileName } from "./useProfileName";
import type { SocialLinks } from "@synara/shared/socialLinks";

export interface ProfileIdentityDraft {
  readonly name: string;
  readonly handle: string;
  readonly avatarColor: string;
  readonly accentColor?: string | null;
  readonly avatarImage: string | null;
  readonly isPublic?: boolean;
  /** "uploaded" is never sent here; uploads go through uploadAvatarPhoto, the only path that can claim it. */
  readonly avatarSource?: UpdatableAvatarSource;
  readonly socialLinks?: SocialLinks;
}

export function useProfileIdentity(defaults: { name: string; handle: string }) {
  const account = useAccount();
  const { name: localName, setName } = useProfileName(defaults.name);
  const { handle: localHandle, setHandle } = useProfileHandle(defaults.handle);
  const { color: localColor, setColor } = useProfileAvatarColor();
  const { image: localImage, setImage } = useProfileAvatarImage();

  const me = account.me;
  const savedProfile = me?.profile ?? null;
  const accountProfile: AccountProfile | null = account.profileSyncEnabled ? savedProfile : null;
  // An unanswered read is not "signed out": treating it so would let an edit land locally and be shadowed later.
  const canEdit = account.signedOut || (me !== null && account.profileSyncEnabled);
  const name = savedProfile?.displayName ?? me?.name ?? localName;
  // Placeholder-avatar initials from the RESOLVED name — the account display
  // name may differ from the machine-local default, and initials derived from
  // the home-dir identity would not match it. deriveInitials is the canonical
  // algorithm (shared with the server and the public page), so the local-only
  // case yields the same glyphs as stats.identity.initials.
  const initials = deriveInitials(name);
  const handle = savedProfile ? `@${savedProfile.handle}` : localHandle;
  const avatarColor = savedProfile?.avatarColor ?? localColor;
  // Signed in, read the account itself, not capability-gated `me`, so this avatar and the sidebar's never disagree.
  const signedInMe = account.me;
  const avatarImage = signedInMe
    ? signedInMe.profile
      ? (signedInMe.profile.avatarUrl ?? null)
      : (signedInMe.image ?? null)
    : localImage;
  const ssoImage = me?.image ?? null;

  const save = async (next: ProfileIdentityDraft): Promise<void> => {
    if (!canEdit) {
      throw new Error(
        "Profile editing is unavailable on this computer. Enable account profile sync first.",
      );
    }
    if (me && !accountProfile) {
      throw new Error("Finish setting up your account profile before editing it.");
    }
    if (accountProfile) {
      await account.updateProfile.mutateAsync({
        handle: next.handle.replace(/^@/, ""),
        previousHandle: accountProfile.handle,
        displayName: next.name.trim().length > 0 ? next.name.trim() : name,
        avatarColor: next.avatarColor,
        ...(next.accentColor !== undefined ? { accentColor: next.accentColor } : {}),
        ...(next.isPublic !== undefined ? { public: next.isPublic } : {}),
        ...(next.avatarSource !== undefined ? { avatarSource: next.avatarSource } : {}),
        ...(next.socialLinks !== undefined ? { socialLinks: next.socialLinks } : {}),
        utcOffsetMinutes: -new Date().getTimezoneOffset(),
      });
    }
    setName(next.name);
    setHandle(next.handle);
    setColor(next.avatarColor);
    if (!accountProfile) {
      setImage(next.avatarImage);
    }
  };

  const uploadAvatarPhoto = async (dataUrl: string): Promise<void> => {
    const { bytes, contentType } = avatarDataUrlToUpload(dataUrl);
    await account.uploadAvatar.mutateAsync({ bytes, contentType });
  };

  const removeUploadedAvatar = async (): Promise<void> => {
    await account.deleteAvatar.mutateAsync();
  };

  return {
    name,
    initials,
    handle,
    avatarColor,
    avatarImage,
    ssoImage,
    accountProfile,
    publicProfileAvailable: me?.publicProfileAvailable,
    canEdit,
    save,
    uploadAvatarPhoto,
    removeUploadedAvatar,
  } as const;
}
