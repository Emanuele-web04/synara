import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { desktopFlavorFromProtocol } from "@synara/shared/betaFeatures";
import { APP_VERSION } from "~/branding";
import { AnnouncementSheet } from "~/components/AnnouncementSheet";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { TriangleAlertIcon } from "~/lib/icons";
import { openExternalLink } from "~/lib/linkChips";
import { fetchRemoteAnnouncementFeed, selectRemoteAnnouncement } from "./feed";

const STORAGE_KEY = "synara:remote-announcements:seen:v1";
const SeenSchema = Schema.Array(Schema.String);
const EMPTY: readonly string[] = [];

export function RemoteAnnouncementDialog() {
  const { t } = useTranslation();
  const [seen, setSeen] = useLocalStorage(STORAGE_KEY, EMPTY, SeenSchema);
  const flavor = desktopFlavorFromProtocol(window.location.protocol, import.meta.env.DEV);
  const enabled = flavor === "production" || flavor === "beta" || flavor === "remote";
  const feed = useQuery({
    queryKey: ["remote-announcement-feed"],
    queryFn: ({ signal }) => fetchRemoteAnnouncementFeed(signal),
    enabled,
    retry: false,
    staleTime: 30 * 60 * 1000,
    refetchInterval: 30 * 60 * 1000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const notice = enabled
    ? selectRemoteAnnouncement(feed.data, flavor, APP_VERSION, seen, Date.now())
    : null;
  if (!notice) return null;
  const acknowledge = () =>
    setSeen((current) => [...current.filter((id) => id !== notice.id), notice.id].slice(-100));
  return (
    <AnnouncementSheet
      open
      order="last"
      hero={<TriangleAlertIcon className="size-12 text-foreground" aria-hidden="true" />}
      title={notice.title}
      description={notice.message}
      dismissLabel={t("common:notNow")}
      confirmLabel={t("common:learnMore")}
      onDismiss={acknowledge}
      onConfirm={() => {
        acknowledge();
        openExternalLink(notice.url);
      }}
    />
  );
}
