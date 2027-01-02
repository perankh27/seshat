import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Plus,
  Users,
} from "lucide-react";
import { useI18n } from "../i18n";
import type {
  DayEntityPropChip,
  DayRelatedEntity,
  EntityListItem,
  EntityRefBadge,
} from "../types";
import { EmbedObjectCard } from "./EmbedObjectCard";

type CommViewMode = "by_contact" | "chronological";
type CommDirectionBucket = "von" | "an" | "other";

const VIEW_MODE_STORAGE_KEY = "seshat_journal_comm_view_mode";
const NO_CONTACT_KEY = "__no_contact__";

function loadCommViewMode(): CommViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "chronological"
      ? "chronological"
      : "by_contact";
  } catch {
    return "by_contact";
  }
}

function isContactChip(chip: DayEntityPropChip): boolean {
  if (!chip.entityRefId) return false;
  const t = chip.title.trim().toLowerCase();
  return t === "kontakt" || t === "contact";
}

function isDirectionChip(chip: DayEntityPropChip): boolean {
  const t = chip.title.trim().toLowerCase();
  return t === "richtung" || t === "direction";
}

const TIME_HM_RE = /\b(\d{1,2}):(\d{2})\b/;

function extractTimeSortKey(item: DayRelatedEntity): string {
  const timeChip = item.properties.find((c) => {
    const t = c.title.trim().toLowerCase();
    return t === "uhrzeit" || t === "time" || TIME_HM_RE.test(c.displayValue);
  });
  if (timeChip) {
    const m = timeChip.displayValue.match(TIME_HM_RE);
    if (m) {
      return `${m[1].padStart(2, "0")}:${m[2]}`;
    }
  }
  return "99:99";
}

function compareByCommTime(a: DayRelatedEntity, b: DayRelatedEntity): number {
  const ta = extractTimeSortKey(a);
  const tb = extractTimeSortKey(b);
  if (ta !== tb) return ta.localeCompare(tb);
  return a.title.localeCompare(b.title, "de");
}

function extractContactFromItem(
  item: DayRelatedEntity,
  entityById: Map<string, EntityListItem>,
): { id: string; title: string; icon: string; chipPredicateId: string } | null {
  const chip =
    item.properties.find((c) => isContactChip(c)) ??
    item.properties.find((c) => Boolean(c.entityRefId));
  if (!chip?.entityRefId) return null;
  const ent = entityById.get(chip.entityRefId);
  return {
    id: chip.entityRefId,
    title: ent?.title || chip.displayValue,
    icon: ent?.icon || chip.icon || "👤",
    chipPredicateId: chip.predicateId,
  };
}

function extractDirectionFromItem(
  item: DayRelatedEntity,
): { bucket: CommDirectionBucket; chipPredicateId: string | null } {
  const chip = item.properties.find((c) => isDirectionChip(c));
  if (!chip) return { bucket: "other", chipPredicateId: null };
  const raw = chip.displayValue.trim().toLowerCase();
  if (raw === "von" || raw === "from" || raw === "eingehend" || raw === "incoming") {
    return { bucket: "von", chipPredicateId: chip.predicateId };
  }
  if (raw === "an" || raw === "to" || raw === "ausgehend" || raw === "outgoing") {
    return { bucket: "an", chipPredicateId: chip.predicateId };
  }
  return { bucket: "other", chipPredicateId: chip.predicateId };
}

interface ContactCommGroup {
  key: string;
  contact: { id: string; title: string; icon: string } | null;
  incoming: Array<{ item: DayRelatedEntity; hiddenPredIds: Set<string> }>;
  outgoing: Array<{ item: DayRelatedEntity; hiddenPredIds: Set<string> }>;
  other: Array<{ item: DayRelatedEntity; hiddenPredIds: Set<string> }>;
  total: number;
}

interface JournalCommunicationTabProps {
  journalDayKey: string;
  formattedDay: string;
  typeBadge: EntityRefBadge;
  items: DayRelatedEntity[];
  allEntities: EntityListItem[];
  expandedDayEntityIds: Record<string, boolean>;
  autoFocusDayEntityId: string | null;
  onToggleExpand: (entityId: string) => void;
  onCollapseEntity: (entityId: string) => void;
  onSelectEntity: (entityId: string) => void;
  onWorkspaceMutated?: () => void;
  onNewCommunication?: (opts?: { contactId?: string; direction?: "von" | "an" }) => void;
}

export function JournalCommunicationTab({
  journalDayKey,
  formattedDay,
  typeBadge,
  items,
  allEntities,
  expandedDayEntityIds,
  autoFocusDayEntityId,
  onToggleExpand,
  onCollapseEntity,
  onSelectEntity,
  onWorkspaceMutated,
  onNewCommunication,
}: JournalCommunicationTabProps) {
  const { tx } = useI18n();
  const [viewMode, setViewMode] = useState<CommViewMode>(loadCommViewMode);
  const [mobileTabs, setMobileTabs] = useState<Record<string, CommDirectionBucket>>({});

  const entityById = useMemo(() => {
    const map = new Map<string, EntityListItem>();
    for (const e of allEntities) map.set(e.id, e);
    return map;
  }, [allEntities]);

  const setAndPersistViewMode = (mode: CommViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore storage quota errors
    }
  };

  const contactGroups = useMemo<ContactCommGroup[]>(() => {
    const map = new Map<string, ContactCommGroup>();
    for (const item of items) {
      const contactInfo = extractContactFromItem(item, entityById);
      const dirInfo = extractDirectionFromItem(item);
      const key = contactInfo ? contactInfo.id : NO_CONTACT_KEY;
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          contact: contactInfo
            ? { id: contactInfo.id, title: contactInfo.title, icon: contactInfo.icon }
            : null,
          incoming: [],
          outgoing: [],
          other: [],
          total: 0,
        };
        map.set(key, group);
      }
      const hiddenPredIds = new Set<string>();
      if (contactInfo) hiddenPredIds.add(contactInfo.chipPredicateId);
      if (dirInfo.chipPredicateId) hiddenPredIds.add(dirInfo.chipPredicateId);

      const wrapped = { item, hiddenPredIds };
      if (dirInfo.bucket === "von") group.incoming.push(wrapped);
      else if (dirInfo.bucket === "an") group.outgoing.push(wrapped);
      else group.other.push(wrapped);
      group.total += 1;
    }

    const list = Array.from(map.values());
    for (const grp of list) {
      grp.incoming.sort((a, b) => compareByCommTime(a.item, b.item));
      grp.outgoing.sort((a, b) => compareByCommTime(a.item, b.item));
      grp.other.sort((a, b) => compareByCommTime(a.item, b.item));
    }
    list.sort((a, b) => {
      if (a.key === NO_CONTACT_KEY) return 1;
      if (b.key === NO_CONTACT_KEY) return -1;
      return (a.contact?.title ?? "").localeCompare(b.contact?.title ?? "", "de");
    });
    return list;
  }, [items, entityById]);

  const sortedChronologicalItems = useMemo(
    () => [...items].sort(compareByCommTime),
    [items],
  );

  // If a new communication was just created and auto-focused, ensure its mobile tab is active
  useEffect(() => {
    if (!autoFocusDayEntityId) return;
    for (const group of contactGroups) {
      if (group.incoming.some((x) => x.item.entityId === autoFocusDayEntityId)) {
        setMobileTabs((prev) => ({ ...prev, [group.key]: "von" }));
        return;
      }
      if (group.outgoing.some((x) => x.item.entityId === autoFocusDayEntityId)) {
        setMobileTabs((prev) => ({ ...prev, [group.key]: "an" }));
        return;
      }
      if (group.other.some((x) => x.item.entityId === autoFocusDayEntityId)) {
        setMobileTabs((prev) => ({ ...prev, [group.key]: "other" }));
        return;
      }
    }
  }, [autoFocusDayEntityId, contactGroups]);

  const getActiveMobileTab = (group: ContactCommGroup): CommDirectionBucket => {
    const chosen = mobileTabs[group.key];
    if (chosen) {
      if (chosen === "other" && group.other.length === 0) {
        return group.incoming.length > 0 ? "von" : "an";
      }
      return chosen;
    }
    if (group.incoming.length > 0) return "von";
    if (group.outgoing.length > 0) return "an";
    if (group.other.length > 0) return "other";
    return "von";
  };

  const renderMessageCard = (
    item: DayRelatedEntity,
    hiddenPredIds?: Set<string>,
    compact = false,
  ) => {
    const expanded = Boolean(expandedDayEntityIds[item.entityId]);
    const visibleChips = hiddenPredIds
      ? item.properties.filter((c) => !hiddenPredIds.has(c.predicateId))
      : item.properties;

    return (
      <article
        key={item.entityId}
        className={compact ? "day-rel-card jcomm-msg-card" : "day-rel-card"}
      >
        <div className="day-rel-card-head">
          <button
            type="button"
            className="icon-btn"
            onClick={() => onToggleExpand(item.entityId)}
            title={
              expanded
                ? tx("Einklappen", "Collapse")
                : tx("Live-Inhalt aufklappen", "Expand live content")
            }
            aria-label={expanded ? tx("Einklappen", "Collapse") : tx("Aufklappen", "Expand")}
          >
            {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
          <button
            type="button"
            className="day-rel-title-btn"
            onClick={() => onSelectEntity(item.entityId)}
          >
            <span>{item.icon}</span>
            <span>{item.title}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onSelectEntity(item.entityId)}
            title={tx("Objekt öffnen", "Open object")}
            aria-label={tx("Objekt öffnen", "Open object")}
          >
            <ExternalLink size={13} />
          </button>
        </div>

        {visibleChips.length > 0 && (
          <div className="day-rel-chips">
            {visibleChips.map((chip) =>
              chip.entityRefId ? (
                <button
                  key={chip.predicateId}
                  type="button"
                  className="pill pill-toggle"
                  title={`${chip.title}: ${chip.displayValue}`}
                  onClick={() => onSelectEntity(chip.entityRefId!)}
                >
                  <span>{chip.icon}</span>
                  <span>{chip.displayValue}</span>
                </button>
              ) : (
                <span
                  key={chip.predicateId}
                  className="pill"
                  title={`${chip.title}: ${chip.displayValue}`}
                >
                  <span>{chip.icon}</span>
                  <span>{chip.displayValue}</span>
                </span>
              ),
            )}
          </div>
        )}

        {expanded ? (
          <div className="day-rel-live-embed">
            <EmbedObjectCard
              entityId={item.entityId}
              fallbackTitle={item.title}
              fallbackIcon={item.icon}
              collapsed={false}
              autoFocus={autoFocusDayEntityId === item.entityId}
              allEntities={allEntities}
              onToggleCollapsed={() => onCollapseEntity(item.entityId)}
              onDeleteEmbed={() => onCollapseEntity(item.entityId)}
              onSelectEntity={onSelectEntity}
              onMutated={onWorkspaceMutated}
            />
          </div>
        ) : (
          item.snippet && <p className="day-rel-snippet">{item.snippet}</p>
        )}
      </article>
    );
  };

  return (
    <section aria-label={`${typeBadge.title} (${journalDayKey})`}>
      <div className="section-bar jcomm-section-bar">
        <h2 className="section-title">
          {typeBadge.icon} {typeBadge.title} · {formattedDay} ({items.length})
        </h2>

        <div className="jcomm-bar-actions">
          {items.length > 0 && (
            <div
              className="jcomm-view-toggle"
              role="group"
              aria-label={tx("Ansicht wechseln", "Switch view")}
            >
              <button
                type="button"
                className="jcomm-view-btn"
                data-active={viewMode === "by_contact"}
                onClick={() => setAndPersistViewMode("by_contact")}
                title={tx(
                  "Nach Kontakt gruppiert (Desktop: von/an nebeneinander, Mobil: Tabs)",
                  "Grouped by contact (Desktop: from/to side-by-side, Mobile: tabs)",
                )}
              >
                <Users size={13} />
                <span>{tx("Nach Kontakt", "By contact")}</span>
              </button>
              <button
                type="button"
                className="jcomm-view-btn"
                data-active={viewMode === "chronological"}
                onClick={() => setAndPersistViewMode("chronological")}
                title={tx("Alle Kommunikationen chronologisch auflisten", "List all communications chronologically")}
              >
                <Clock size={13} />
                <span>{tx("Chronologisch", "Chronological")}</span>
              </button>
            </div>
          )}

          {onNewCommunication && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onNewCommunication()}
              title={tx(
                `Neues Objekt vom Typ „${typeBadge.title}“ für den ${journalDayKey} anlegen`,
                `Create new "${typeBadge.title}" object for ${journalDayKey}`,
              )}
            >
              <Plus size={14} />
              <span>{tx(`Neue ${typeBadge.title}`, `New ${typeBadge.title}`)}</span>
            </button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-state search-empty-state">
          <div>
            {tx(
              `Keine Objekte vom Typ „${typeBadge.title}“ mit Datum ${journalDayKey} vorhanden.`,
              `No "${typeBadge.title}" objects matching date ${journalDayKey} yet.`,
            )}
          </div>
          {onNewCommunication && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => onNewCommunication()}
            >
              <Plus size={14} />
              <span>
                {tx(
                  `${typeBadge.icon} ${typeBadge.title} für diesen Tag anlegen`,
                  `Create ${typeBadge.icon} ${typeBadge.title} for this day`,
                )}
              </span>
            </button>
          )}
        </div>
      ) : viewMode === "chronological" ? (
        <div className="day-rel-list">
          {sortedChronologicalItems.map((item) => renderMessageCard(item))}
        </div>
      ) : (
        <div className="jcomm-contact-list">
          {contactGroups.map((group) => {
            const activeMobileTab = getActiveMobileTab(group);
            const contactName = group.contact?.title ?? null;

            return (
              <section key={group.key} className="jcomm-contact-card">
                <header className="jcomm-contact-head">
                  {group.contact ? (
                    <button
                      type="button"
                      className="jcomm-contact-title-btn"
                      onClick={() => onSelectEntity(group.contact!.id)}
                      title={tx(`Kontakt „${group.contact.title}“ öffnen`, `Open contact "${group.contact.title}"`)}
                    >
                      <span className="jcomm-contact-icon">{group.contact.icon}</span>
                      <span className="jcomm-contact-name">{group.contact.title}</span>
                      <ExternalLink size={12} className="jcomm-contact-ext" />
                    </button>
                  ) : (
                    <span className="jcomm-contact-title-plain">
                      <span className="jcomm-contact-icon">💬</span>
                      <span className="jcomm-contact-name">
                        {tx("Ohne verknüpften Kontakt", "Without linked contact")}
                      </span>
                    </span>
                  )}

                  <div className="jcomm-contact-badges">
                    <span
                      className="jcomm-dir-count"
                      data-dir="von"
                      data-empty={group.incoming.length === 0 ? "true" : undefined}
                    >
                      <ArrowDownLeft size={12} />
                      <span>{tx("von", "from")} {group.incoming.length}</span>
                    </span>
                    <span
                      className="jcomm-dir-count"
                      data-dir="an"
                      data-empty={group.outgoing.length === 0 ? "true" : undefined}
                    >
                      <ArrowUpRight size={12} />
                      <span>{tx("an", "to")} {group.outgoing.length}</span>
                    </span>
                    {group.other.length > 0 && (
                      <span className="jcomm-dir-count" data-dir="other">
                        <span>{tx("sonstige", "other")} {group.other.length}</span>
                      </span>
                    )}
                  </div>
                </header>

                {/* Mobile-only direction tabs (<= 760px) */}
                <div
                  className="jcomm-mobile-tabs"
                  role="tablist"
                  aria-label={tx("Richtung wählen", "Choose direction")}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMobileTab === "von"}
                    className="jcomm-mobile-tab"
                    data-dir="von"
                    data-active={activeMobileTab === "von"}
                    onClick={() =>
                      setMobileTabs((prev) => ({ ...prev, [group.key]: "von" }))
                    }
                  >
                    <ArrowDownLeft size={14} />
                    <span>{tx("von", "from")}</span>
                    <span className="jcomm-mobile-tab-count">{group.incoming.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeMobileTab === "an"}
                    className="jcomm-mobile-tab"
                    data-dir="an"
                    data-active={activeMobileTab === "an"}
                    onClick={() =>
                      setMobileTabs((prev) => ({ ...prev, [group.key]: "an" }))
                    }
                  >
                    <ArrowUpRight size={14} />
                    <span>{tx("an", "to")}</span>
                    <span className="jcomm-mobile-tab-count">{group.outgoing.length}</span>
                  </button>
                  {group.other.length > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeMobileTab === "other"}
                      className="jcomm-mobile-tab"
                      data-dir="other"
                      data-active={activeMobileTab === "other"}
                      onClick={() =>
                        setMobileTabs((prev) => ({ ...prev, [group.key]: "other" }))
                      }
                    >
                      <span>{tx("Allgemein", "General")}</span>
                      <span className="jcomm-mobile-tab-count">{group.other.length}</span>
                    </button>
                  )}
                </div>

                {/* Desktop: 2 columns side-by-side; Mobile: active tab panel */}
                <div className="jcomm-split-grid">
                  {/* Left column / Mobile tab: Incoming (von) */}
                  <div
                    className="jcomm-col"
                    data-dir="von"
                    data-mobile-active={activeMobileTab === "von"}
                  >
                    <div className="jcomm-col-head">
                      <span className="jcomm-col-label" data-dir="von">
                        <ArrowDownLeft size={14} />
                        <span>
                          {tx("Eingehend (von)", "Incoming (from)")} · {group.incoming.length}
                        </span>
                      </span>
                      {onNewCommunication && group.incoming.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm jcomm-col-add-btn"
                          onClick={() =>
                            onNewCommunication({
                              contactId: group.contact?.id,
                              direction: "von",
                            })
                          }
                          title={
                            contactName
                              ? tx(
                                  `Eingehende Nachricht von „${contactName}“ hinzufügen`,
                                  `Add incoming message from "${contactName}"`,
                                )
                              : tx("Eingehende Nachricht hinzufügen", "Add incoming message")
                          }
                        >
                          <Plus size={13} />
                          <span>{tx("von", "from")}</span>
                        </button>
                      )}
                    </div>

                    {group.incoming.length > 0 ? (
                      <div className="jcomm-col-items">
                        {group.incoming.map(({ item, hiddenPredIds }) =>
                          renderMessageCard(item, hiddenPredIds, true),
                        )}
                      </div>
                    ) : (
                      <div className="jcomm-col-empty">
                        {onNewCommunication ? (
                          <button
                            type="button"
                            className="jcomm-quick-create-slot"
                            onClick={() =>
                              onNewCommunication({
                                contactId: group.contact?.id,
                                direction: "von",
                              })
                            }
                          >
                            <Plus size={14} />
                            <span>
                              {contactName
                                ? tx(
                                    `Nachricht von ${contactName} erfassen`,
                                    `Log message from ${contactName}`,
                                  )
                                : tx("Eingehende Nachricht erfassen", "Log incoming message")}
                            </span>
                          </button>
                        ) : (
                          <span className="jcomm-col-empty-text">
                            {tx("Keine eingehende Nachricht", "No incoming message")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right column / Mobile tab: Outgoing (an) */}
                  <div
                    className="jcomm-col"
                    data-dir="an"
                    data-mobile-active={activeMobileTab === "an"}
                  >
                    <div className="jcomm-col-head">
                      <span className="jcomm-col-label" data-dir="an">
                        <ArrowUpRight size={14} />
                        <span>
                          {tx("Ausgehend (an)", "Outgoing (to)")} · {group.outgoing.length}
                        </span>
                      </span>
                      {onNewCommunication && group.outgoing.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-sm jcomm-col-add-btn"
                          onClick={() =>
                            onNewCommunication({
                              contactId: group.contact?.id,
                              direction: "an",
                            })
                          }
                          title={
                            contactName
                              ? tx(
                                  `Antwort / Nachricht an „${contactName}“ hinzufügen`,
                                  `Add reply / message to "${contactName}"`,
                                )
                              : tx("Ausgehende Nachricht hinzufügen", "Add outgoing message")
                          }
                        >
                          <Plus size={13} />
                          <span>{tx("an", "to")}</span>
                        </button>
                      )}
                    </div>

                    {group.outgoing.length > 0 ? (
                      <div className="jcomm-col-items">
                        {group.outgoing.map(({ item, hiddenPredIds }) =>
                          renderMessageCard(item, hiddenPredIds, true),
                        )}
                      </div>
                    ) : (
                      <div className="jcomm-col-empty">
                        {onNewCommunication ? (
                          <button
                            type="button"
                            className="jcomm-quick-create-slot"
                            onClick={() =>
                              onNewCommunication({
                                contactId: group.contact?.id,
                                direction: "an",
                              })
                            }
                          >
                            <Plus size={14} />
                            <span>
                              {contactName
                                ? group.incoming.length > 0
                                  ? tx(
                                      `Antwort an ${contactName} schreiben`,
                                      `Write reply to ${contactName}`,
                                    )
                                  : tx(
                                      `Nachricht an ${contactName} schreiben`,
                                      `Write message to ${contactName}`,
                                    )
                                : tx("Ausgehende Nachricht erfassen", "Log outgoing message")}
                            </span>
                          </button>
                        ) : (
                          <span className="jcomm-col-empty-text">
                            {tx("Keine ausgehende Nachricht", "No outgoing message")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Neutral / without direction entries (desktop: below grid; mobile: 3rd tab) */}
                {group.other.length > 0 && (
                  <div
                    className="jcomm-other-strip"
                    data-mobile-active={activeMobileTab === "other"}
                  >
                    <div className="jcomm-other-head">
                      {tx("Ohne Richtung (z. B. Gespräch / Import)", "Without direction (e.g. call / import)")} ·{" "}
                      {group.other.length}
                    </div>
                    <div className="jcomm-col-items">
                      {group.other.map(({ item, hiddenPredIds }) =>
                        renderMessageCard(item, hiddenPredIds, true),
                      )}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
