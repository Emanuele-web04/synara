import type { GitHubInboxItem, GitHubInboxSort, ProjectId } from "@synara/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { resolveSidebarThreadListPaging } from "~/components/Sidebar.logic";
import {
  SidebarCollapsibleSection,
  SidebarSectionLabel,
  SidebarShowMoreRow,
} from "~/components/SidebarListSection";
import {
  pullRequestListEntryKey,
  type PullRequestListGroup,
  type PullRequestListGroupKey,
} from "./pullRequestList.logic";
import { PullRequestRow } from "./PullRequestRow";

const SECTION_PAGE_SIZE = 10;

// The list bleeds past the column padding so hover halos and focus rings are not clipped by the disclosure region.
const LIST_BLEED_CLASS_NAME = "-mx-3";
const LIST_INSET_CLASS_NAME = "px-3";

export const PullRequestList = function PullRequestList({
  groups,
  sort,
  isSelected,
  isSectionOpen,
  onToggleSection,
  showProjectTitle: showProjectTitleProp,
  projectIconFor,
  onSelect,
  onTogglePinned,
}: {
  groups: ReadonlyArray<PullRequestListGroup>;
  sort: GitHubInboxSort;
  isSelected: (entry: GitHubInboxItem) => boolean;
  isSectionOpen: (key: PullRequestListGroupKey) => boolean;
  onToggleSection: (key: PullRequestListGroupKey) => void;
  showProjectTitle?: boolean;
  projectIconFor?: (projectId: ProjectId) => ReactNode;
  onSelect: (entry: GitHubInboxItem) => void;
  onTogglePinned: (entry: GitHubInboxItem) => void;
}) {
  const showProjectTitle = showProjectTitleProp ?? false;
  const [extraPages, setExtraPages] = useState<Partial<Record<PullRequestListGroupKey, number>>>(
    {},
  );
  const pinFocusKey = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = pinFocusKey.current;
    if (key === null) return;
    pinFocusKey.current = null;
    const pin = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>("[data-pull-request-row]") ?? [],
    )
      .find((row) => `${row.dataset.repository}#${row.dataset.pullRequestNumber}` === key)
      ?.parentElement?.querySelector<HTMLElement>("button[aria-pressed]");
    pin?.focus();
  });
  const renderEntry = (entry: GitHubInboxItem) => (
    <PullRequestRow
      key={pullRequestListEntryKey(entry)}
      entry={entry}
      sort={sort}
      showProjectTitle={showProjectTitle}
      {...(showProjectTitle && projectIconFor
        ? { projectIcon: projectIconFor(entry.projectId) }
        : {})}
      selected={isSelected(entry)}
      onClick={onSelect}
      onTogglePinned={(current) => {
        pinFocusKey.current = `${current.repository}#${current.number}`;
        onTogglePinned(current);
      }}
    />
  );
  return (
    <div ref={containerRef} className={`flex flex-col gap-3 ${LIST_BLEED_CLASS_NAME}`}>
      {groups.map((group) => {
        const paging = resolveSidebarThreadListPaging({
          totalCount: group.entries.length,
          baseLimit: SECTION_PAGE_SIZE,
          pageSize: SECTION_PAGE_SIZE,
          requestedExtraPages: extraPages[group.key] ?? 0,
        });
        const setPages = (pages: number) =>
          setExtraPages((current) => ({ ...current, [group.key]: Math.max(0, pages) }));
        const rows = (
          <>
            {group.entries.slice(0, paging.previewLimit).map(renderEntry)}
            <SidebarShowMoreRow
              canShowMore={paging.canShowMore}
              canShowLess={paging.canShowLess}
              onShowMore={() => setPages(paging.effectiveExtraPages + 1)}
              onShowLess={() => setPages(paging.effectiveExtraPages - 1)}
              className={LIST_INSET_CLASS_NAME}
            />
          </>
        );
        return (
          <section key={group.key} aria-label={group.label} data-inbox-section={group.key}>
            {group.key === "pinned" || group.key === "all" ? (
              <>
                {group.key === "pinned" || groups.length > 1 ? (
                  <SidebarSectionLabel
                    as="h2"
                    label={group.label}
                    className={LIST_INSET_CLASS_NAME}
                  />
                ) : null}
                <div className="flex flex-col gap-0.5">{rows}</div>
              </>
            ) : (
              <SidebarCollapsibleSection
                label={group.label}
                open={isSectionOpen(group.key)}
                onToggle={() => onToggleSection(group.key)}
                headerClassName={LIST_INSET_CLASS_NAME}
                headingLevel={2}
              >
                {rows}
              </SidebarCollapsibleSection>
            )}
          </section>
        );
      })}
    </div>
  );
};
