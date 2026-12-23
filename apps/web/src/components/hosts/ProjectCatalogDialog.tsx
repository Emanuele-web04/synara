import { useQuery } from "@tanstack/react-query";
import { accountStatusQueryOptions } from "~/lib/accountReactQuery";
import { useEffect, useState } from "react";
import { useStore } from "~/store";
import { ensureNativeApi } from "~/nativeApi";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import { addWsTransportStateListener, type WsTransportState } from "~/wsTransportEvents";
import {
  catalogSuggestions,
  checkoutKey,
  emptyCatalog,
  excludeSuggestion,
  linkCheckouts,
  observeCheckouts,
  splitGroup,
  unlinkCheckout,
  type CatalogCheckout,
  type ProjectCatalog,
} from "~/lib/projectCatalog/model";
import {
  projectCatalogKey,
  readProjectCatalog,
  saveProjectCatalog,
} from "~/lib/projectCatalog/storage";
import { openCatalogCheckout } from "~/lib/projectCatalog/navigation";
import { PROJECT_COLORS, projectColorValue } from "~/lib/projectAppearance";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { settleAfter } from "~/lib/settle";
import { getFormatLocale, t } from "~/i18n";

function loadInitialCatalog(): {
  key: string | null;
  catalog: ProjectCatalog;
  ready: boolean;
  error: string | null;
} {
  const key = projectCatalogKey();
  if (!key) return { key, catalog: emptyCatalog(), ready: false, error: null };
  try {
    return { key, catalog: readProjectCatalog(key), ready: true, error: null };
  } catch (cause) {
    return { key, catalog: emptyCatalog(), ready: false, error: String(cause) };
  }
}

export function ProjectCatalogDialog({ onClose }: { onClose: () => void }) {
  useQuery(accountStatusQueryOptions());
  const context = readExecutionContext();
  const projects = useStore((store) => store.projects);
  const hydrated = useStore((store) => store.threadsHydrated);
  const [initial] = useState(loadInitialCatalog);
  const key = initial.key;
  const [catalog, setCatalog] = useState<ProjectCatalog>(initial.catalog);
  const [error, setError] = useState<string | null>(initial.error);
  const ready = initial.ready;
  const [state, setState] = useState<WsTransportState>("connecting");
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => addWsTransportStateListener(setState, { replayCurrent: true }), []);
  const currentKey = projectCatalogKey();
  useEffect(() => {
    if (key !== currentKey) onClose();
  }, [key, currentKey, onClose]);
  const editable = ready && state === "open" && !busy && key === projectCatalogKey();
  useEffect(() => {
    if (!key || !context || !ready || !hydrated || state !== "open") return;
    try {
      const next = observeCheckouts(
        readProjectCatalog(key),
        context.execution.environmentId,
        projects.map((project) => ({
          environmentId: context.execution.environmentId,
          projectId: project.id,
          name: project.localName ?? project.name,
          cwd: project.cwd,
          hostName: context.remote ? context.execution.label : "This computer",
          channel: context.remote?.channel ?? context.controller.channel ?? "local",
          ...(context.remoteHostId ? { hostId: context.remoteHostId } : {}),
          observedAt: new Date().toISOString(),
          repositoryUrls: [],
        })),
      );
      saveProjectCatalog(key, next);
      setCatalog(next);
    } catch (cause) {
      setError(String(cause));
    }
  }, [key, context, ready, hydrated, projects, state]);
  const save = (next: ProjectCatalog) => {
    if (!editable || !key) return;
    try {
      saveProjectCatalog(key, next);
      setCatalog(next);
      setError(null);
    } catch (cause) {
      setError(String(cause));
    }
  };
  const scan = async () => {
    if (!editable || !context || !key) return;
    setBusy(true);
    setError(null);
    await settleAfter(
      async () => {
        try {
          const updated = new Map<string, string[]>();
          for (const checkout of catalog.checkouts.filter(
            (item) => !item.missing && item.environmentId === context.execution.environmentId,
          )) {
            const result = await ensureNativeApi().git.githubRepository({ cwd: checkout.cwd });
            updated.set(
              checkoutKey(checkout),
              result.repositories.map((repository) => repository.url),
            );
          }
          const latest = readProjectCatalog(key);
          const next = {
            ...latest,
            checkouts: latest.checkouts.map((item) => ({
              ...item,
              repositoryUrls: updated.get(checkoutKey(item)) ?? item.repositoryUrls,
            })),
          };
          saveProjectCatalog(key, next);
          setCatalog(next);
        } catch (cause) {
          setError(String(cause));
        }
      },
      () => setBusy(false),
    );
  };
  const open = async (checkout: CatalogCheckout) => {
    if (!editable) return;
    setBusy(true);
    await settleAfter(
      async () => {
        try {
          await openCatalogCheckout(checkout);
          onClose();
        } catch (cause) {
          setError(String(cause));
        }
      },
      () => setBusy(false),
    );
  };
  const row = (checkout: CatalogCheckout) => (
    <div className="flex items-center gap-3 py-2" key={checkoutKey(checkout)}>
      <input
        type="checkbox"
        aria-label={t("workspace:selectCheckoutnameOnHostname", {
          checkoutName: checkout.name,
          hostName: checkout.hostName,
        })}
        checked={selected.includes(checkoutKey(checkout))}
        disabled={!editable}
        onChange={(event) =>
          setSelected((current) =>
            event.target.checked
              ? [...current, checkoutKey(checkout)]
              : current.filter((key) => key !== checkoutKey(checkout)),
          )
        }
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui">
          {checkout.name}{" "}
          <span className="text-muted-foreground">
            · {checkout.hostName} · {checkout.channel}
          </span>
        </p>
        <p className="truncate text-ui-xs text-muted-foreground" title={checkout.cwd}>
          {checkout.cwd}
        </p>
        <p className="text-ui-xs text-muted-foreground">
          {checkout.missing
            ? t("workspace:noLongerInTheLatestHostSnapshot")
            : checkout.environmentId === context?.execution.environmentId
              ? t("workspace:selectedHost")
              : t("workspace:savedAvailabilityCheckedWhenOpening", {
                  date: new Date(checkout.observedAt).toLocaleString(getFormatLocale()),
                })}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={!editable || checkout.missing}
        onClick={() => void open(checkout)}
      >
        {checkout.environmentId === context?.execution.environmentId
          ? t("workspace:open4")
          : t("workspace:switchAndOpen")}
      </Button>
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("workspace:linkedProjects")}</DialogTitle>
          <DialogDescription>
            {t("workspace:chooseTheCheckoutToOpenLinkingKeepsFiles")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-5">
          {state !== "open" ? (
            <p role="status" className="text-ui text-muted-foreground">
              {t("workspace:offlineCatalogSavedMetadataOnlyReconnectToMake")}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-ui text-destructive">
              {error}
            </p>
          ) : null}
          {catalog.groups.map((group) => (
            <section key={group.id} className="rounded-xl border border-border p-3">
              <div className="flex items-center gap-2">
                <Input
                  aria-label={t("workspace:groupName")}
                  value={group.name}
                  disabled={!editable}
                  onChange={(event) =>
                    save({
                      ...catalog,
                      groups: catalog.groups.map((item) =>
                        item.id === group.id ? { ...item, name: event.target.value } : item,
                      ),
                    })
                  }
                />
                <select
                  aria-label={t("workspace:colorForGroupname", { groupName: group.name })}
                  className="rounded-md border border-border bg-background px-2 py-1 text-ui"
                  disabled={!editable}
                  value={group.appearance?.kind === "icon" ? (group.appearance.color ?? "") : ""}
                  onChange={(event) =>
                    save({
                      ...catalog,
                      groups: catalog.groups.map((item) =>
                        item.id === group.id
                          ? {
                              ...item,
                              appearance: {
                                kind: "icon",
                                icon: "folder-2",
                                color:
                                  PROJECT_COLORS.find((color) => color === event.target.value) ??
                                  null,
                              },
                            }
                          : item,
                      ),
                    })
                  }
                >
                  <option value="">{t("workspace:default")}</option>
                  {PROJECT_COLORS.map((color) => (
                    <option key={color}>{color}</option>
                  ))}
                </select>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!editable}
                  onClick={() => save(splitGroup(catalog, group.id))}
                >
                  {t("workspace:splitGroup")}
                </Button>
              </div>
              <div
                style={{
                  borderLeftColor:
                    group.appearance?.kind === "icon" && group.appearance.color
                      ? projectColorValue(group.appearance.color)
                      : "transparent",
                }}
                className="border-l-2 pl-2"
              >
                {group.members.map((ref) => {
                  const checkout = catalog.checkouts.find(
                    (item) => checkoutKey(item) === checkoutKey(ref),
                  );
                  return checkout ? (
                    <div key={checkoutKey(ref)}>
                      {row(checkout)}
                      <div className="flex gap-2 pb-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!editable}
                          onClick={() =>
                            save({
                              ...catalog,
                              groups: catalog.groups.map((item) =>
                                item.id === group.id ? { ...item, preferredCheckout: ref } : item,
                              ),
                            })
                          }
                        >
                          {group.preferredCheckout &&
                          checkoutKey(group.preferredCheckout) === checkoutKey(ref)
                            ? t("workspace:preferredCheckout")
                            : t("workspace:setPreferred")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!editable}
                          onClick={() => save(unlinkCheckout(catalog, group.id, ref))}
                        >
                          {t("workspace:unlink")}
                        </Button>
                      </div>
                    </div>
                  ) : null;
                })}
              </div>
            </section>
          ))}
          <section>
            <p className="text-ui font-medium">{t("workspace:checkouts")}</p>
            {catalog.checkouts
              .filter(
                (item) =>
                  !catalog.groups.some((group) =>
                    group.members.some((ref) => checkoutKey(ref) === checkoutKey(item)),
                  ),
              )
              .map(row)}
            {!catalog.checkouts.length ? (
              <p className="py-3 text-ui text-muted-foreground">
                {t("workspace:openThisCatalogOnEachConnectedHostTo")}
              </p>
            ) : null}
          </section>
          <div className="flex gap-2">
            <Input
              aria-label={t("workspace:newGroupName")}
              placeholder={t("workspace:groupName")}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={!editable}
            />
            <Button
              disabled={!editable || selected.length < 2 || !name.trim()}
              onClick={() => {
                const selectedKeys = new Set(selected);
                save(
                  linkCheckouts(
                    catalog,
                    catalog.checkouts.filter((item) => selectedKeys.has(checkoutKey(item))),
                    name,
                    crypto.randomUUID(),
                  ),
                );
                setSelected([]);
                setName("");
              }}
            >
              {t("workspace:linkSelected")}
            </Button>
          </div>
          <section className="space-y-2">
            <Button variant="outline" disabled={!editable} onClick={() => void scan()}>
              {busy
                ? t("workspace:working")
                : t("workspace:findGitHubMatchesOn", {
                    host: context?.execution.label ?? t("workspace:thisHost"),
                  })}
            </Button>
            <p className="text-ui-xs text-muted-foreground">
              {t("workspace:suggestionsRequireConfirmationMultipleRepositoriesOtherGitServers")}
            </p>
            {catalogSuggestions(catalog).map(([a, b]) => (
              <div
                className="flex items-center gap-2 text-ui-sm"
                key={JSON.stringify([checkoutKey(a), checkoutKey(b)])}
              >
                <p className="flex-1">
                  {a.name} ({a.hostName}) ↔ {b.name} ({b.hostName})
                </p>
                <Button
                  size="sm"
                  disabled={!editable}
                  onClick={() => save(linkCheckouts(catalog, [a, b], a.name, crypto.randomUUID()))}
                >
                  {t("workspace:confirmLink")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!editable}
                  onClick={() => save(excludeSuggestion(catalog, a, b))}
                >
                  {t("workspace:dismiss")}
                </Button>
              </div>
            ))}
          </section>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
