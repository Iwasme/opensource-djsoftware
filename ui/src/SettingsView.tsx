import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Info,
  Moon,
  PencilSimple,
  Plus,
  Sun,
  Trash,
  X,
} from "@phosphor-icons/react";
import { toast } from "sonner";

import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/coss/segmented-control";
import { CossSwitch } from "@/components/coss/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import {
  DEFAULT_STUDIO_SETTINGS,
  type KeyDisplayMode,
  type StudioSettings,
  type TagCategory,
  type Track,
  type WaveformColorMode,
} from "./types";

type SettingsSection = "tags" | "analysis" | "usb" | "library";

interface SettingsViewProps {
  settings: StudioSettings;
  tracks: Track[];
  isDark: boolean;
  maintainBusy: boolean;
  onSetTheme: (dark: boolean) => void;
  onUpdateSettings: (next: StudioSettings) => Promise<void>;
  onRenameOrDeleteTag: (oldName: string, newName: string | null) => Promise<void>;
  onMaintainLibrary: () => Promise<void>;
  onExportBackup: () => Promise<void>;
  onExportRekordboxXml: () => Promise<void>;
  onClose: () => void;
}

function SettingHint({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Details"
          className="inline-grid size-5 place-items-center rounded text-muted-foreground/65 transition-colors hover:text-foreground"
        >
          <Info className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{text}</TooltipContent>
    </Tooltip>
  );
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  tracks,
  isDark,
  maintainBusy,
  onSetTheme,
  onUpdateSettings,
  onRenameOrDeleteTag,
  onMaintainLibrary,
  onExportBackup,
  onExportRekordboxXml,
  onClose,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSection>("tags");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editingCategoryDraft, setEditingCategoryDraft] = useState("");
  const [editingTag, setEditingTag] = useState<{ catId: string; oldTag: string } | null>(null);
  const [editingTagDraft, setEditingTagDraft] = useState("");

  const { tagCounts, uncategorizedTags } = useMemo(() => {
    const counts = new Map<string, number>();
    const categorizedLower = new Set<string>();
    for (const cat of settings.tag_categories) {
      for (const tg of cat.tags) {
        categorizedLower.add(tg.toLowerCase());
      }
    }
    const orphanMap = new Map<string, string>();
    for (const tr of tracks) {
      for (const raw of tr.tags) {
        const clean = raw.trim();
        if (!clean) continue;
        const low = clean.toLowerCase();
        counts.set(low, (counts.get(low) ?? 0) + 1);
        if (!categorizedLower.has(low) && !orphanMap.has(low)) {
          orphanMap.set(low, clean);
        }
      }
    }
    return {
      tagCounts: counts,
      uncategorizedTags: Array.from(orphanMap.values()),
    };
  }, [settings.tag_categories, tracks]);

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCategoryName.trim();
    if (!name) return;
    if (settings.tag_categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      toast.error(`Group “${name}” already exists`);
      return;
    }
    const nextCat: TagCategory = {
      id: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now() % 10000}`,
      name,
      tags: [],
    };
    await onUpdateSettings({
      ...settings,
      tag_categories: [...settings.tag_categories, nextCat],
    });
    setNewCategoryName("");
    toast(`Created tag group “${name}”`);
  };

  const handleDeleteCategory = async (cat: TagCategory) => {
    await onUpdateSettings({
      ...settings,
      tag_categories: settings.tag_categories.filter((c) => c.id !== cat.id),
    });
    toast(`Removed tag group “${cat.name}”`);
  };

  const handleSaveCategoryRename = async (catId: string) => {
    const clean = editingCategoryDraft.trim();
    setEditingCategoryId(null);
    if (!clean) return;
    await onUpdateSettings({
      ...settings,
      tag_categories: settings.tag_categories.map((c) =>
        c.id === catId ? { ...c, name: clean } : c
      ),
    });
  };

  const handleAddTagToCategory = async (catId: string, e: React.FormEvent) => {
    e.preventDefault();
    const raw = (tagDrafts[catId] ?? "").trim();
    if (!raw) return;
    const alreadyExists = settings.tag_categories.some((c) =>
      c.tags.some((t) => t.toLowerCase() === raw.toLowerCase())
    );
    if (alreadyExists) {
      toast.error(`Tag “${raw}” already exists`);
      return;
    }
    await onUpdateSettings({
      ...settings,
      tag_categories: settings.tag_categories.map((c) =>
        c.id === catId ? { ...c, tags: [...c.tags, raw] } : c
      ),
    });
    setTagDrafts((prev) => ({ ...prev, [catId]: "" }));
  };

  const handleCommitTagRename = async () => {
    if (!editingTag) return;
    const { oldTag } = editingTag;
    const clean = editingTagDraft.trim();
    setEditingTag(null);
    if (!clean || clean === oldTag) return;
    await onRenameOrDeleteTag(oldTag, clean);
    toast(`Renamed “${oldTag}” to “${clean}” across library`);
  };

  const handleAdoptOrphanTag = async (tag: string) => {
    const firstCat = settings.tag_categories[0];
    if (!firstCat) {
      await onUpdateSettings({
        ...settings,
        tag_categories: [{ id: "custom", name: "Custom", tags: [tag] }],
      });
      return;
    }
    await onUpdateSettings({
      ...settings,
      tag_categories: settings.tag_categories.map((c, idx) =>
        idx === 0 ? { ...c, tags: [...c.tags, tag] } : c
      ),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
      {/* Header */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-border px-6">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back to songs"
            className="studio-chip h-7 px-2"
          >
            <ArrowLeft className="size-3.5" />
            <span>Songs</span>
          </button>
          <h1 className="type-title">Settings</h1>
        </div>

        <SegmentedControl role="tablist" aria-label="Settings sections">
          {(
            [
              ["tags", "Tags"],
              ["analysis", "Analysis & audio"],
              ["usb", "USB & CDJ"],
              ["library", "Library"],
            ] as const
          ).map(([id, label]) => (
            <SegmentedControlItem
              key={id}
              role="tab"
              aria-selected={activeSection === id}
              active={activeSection === id}
              onClick={() => setActiveSection(id)}
            >
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </header>

      {/* Main Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
          {/* SECTION 1: TAGS */}
          {activeSection === "tags" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <h2 className="type-title">Tag groups</h2>
                  <SettingHint text="Define your own DJ tag categories. Click any tag to rename it across every song in your library; tags export directly to CDJ My Tags and smart lists." />
                </div>

                <form onSubmit={handleAddCategory} className="flex items-center gap-2">
                  <Input
                    placeholder="New group name…"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    className="h-8 w-44 border-transparent bg-foreground/[0.045] text-[0.8125rem]"
                  />
                  <button
                    type="submit"
                    disabled={!newCategoryName.trim()}
                    className="portfolio-cta h-8 px-3"
                  >
                    <Plus className="size-3.5" />
                    <span>Add group</span>
                  </button>
                </form>
              </div>

              {settings.tag_categories.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-xl bg-foreground/[0.03] px-6 py-10 text-center">
                  <p className="type-body font-medium">No tag groups configured</p>
                  <button
                    type="button"
                    className="portfolio-secondary h-8 px-3"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        tag_categories: DEFAULT_STUDIO_SETTINGS.tag_categories,
                      })
                    }
                  >
                    Restore starter groups
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {settings.tag_categories.map((cat) => {
                    const isEditingTitle = editingCategoryId === cat.id;
                    return (
                      <div
                        key={cat.id}
                        className="flex flex-col gap-2.5 rounded-xl bg-foreground/[0.028] p-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          {isEditingTitle ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSaveCategoryRename(cat.id);
                              }}
                              className="flex items-center gap-1.5"
                            >
                              <Input
                                autoFocus
                                value={editingCategoryDraft}
                                onChange={(e) => setEditingCategoryDraft(e.target.value)}
                                onBlur={() => void handleSaveCategoryRename(cat.id)}
                                className="h-7 w-44 text-xs font-semibold"
                              />
                              <Button type="submit" variant="ghost" size="xs">
                                <Check className="size-3.5" />
                              </Button>
                            </form>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <h3 className="type-body font-semibold text-foreground">
                                {cat.name}
                              </h3>
                              <button
                                type="button"
                                aria-label={`Rename ${cat.name}`}
                                onClick={() => {
                                  setEditingCategoryId(cat.id);
                                  setEditingCategoryDraft(cat.name);
                                }}
                                className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                              >
                                <PencilSimple className="size-3.5" />
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleDeleteCategory(cat)}
                            aria-label={`Delete group ${cat.name}`}
                            className="inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash className="size-3.5" />
                            <span>Remove</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {cat.tags.map((tg) => {
                            const count = tagCounts.get(tg.toLowerCase()) ?? 0;
                            const isRenamingThis =
                              editingTag?.catId === cat.id && editingTag.oldTag === tg;

                            if (isRenamingThis) {
                              return (
                                <form
                                  key={tg}
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    void handleCommitTagRename();
                                  }}
                                  className="inline-flex items-center gap-1"
                                >
                                  <Input
                                    autoFocus
                                    value={editingTagDraft}
                                    onChange={(e) => setEditingTagDraft(e.target.value)}
                                    onBlur={() => void handleCommitTagRename()}
                                    className="h-7 w-28 px-2 text-xs"
                                  />
                                </form>
                              );
                            }

                            return (
                              <div
                                key={tg}
                                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-card ps-2.5 pe-1.5 text-xs font-medium text-foreground shadow-2xs dark:bg-white/[0.06] dark:shadow-none"
                              >
                                <button
                                  type="button"
                                  title="Rename tag across library"
                                  onClick={() => {
                                    setEditingTag({ catId: cat.id, oldTag: tg });
                                    setEditingTagDraft(tg);
                                  }}
                                  className="transition-colors hover:text-phosphor-ink"
                                >
                                  {tg}
                                </button>
                                {count > 0 && (
                                  <span className="text-[11px] text-muted-foreground tabular-nums">
                                    {count}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`Delete tag ${tg}`}
                                  onClick={() => {
                                    void onRenameOrDeleteTag(tg, null);
                                    toast(`Deleted tag “${tg}”`);
                                  }}
                                  className="grid size-4 place-items-center rounded text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                                >
                                  <X className="size-3" />
                                </button>
                              </div>
                            );
                          })}

                          <form
                            onSubmit={(e) => void handleAddTagToCategory(cat.id, e)}
                            className="inline-flex items-center gap-1"
                          >
                            <Input
                              placeholder="Add tag…"
                              value={tagDrafts[cat.id] ?? ""}
                              onChange={(e) =>
                                setTagDrafts((prev) => ({ ...prev, [cat.id]: e.target.value }))
                              }
                              className="h-7 w-24 border-transparent bg-foreground/[0.045] px-2 text-xs"
                            />
                            {(tagDrafts[cat.id] ?? "").trim() && (
                              <button type="submit" className="portfolio-secondary h-7 px-2 text-xs">
                                Add
                              </button>
                            )}
                          </form>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {uncategorizedTags.length > 0 && (
                <div className="flex flex-col gap-2 rounded-xl bg-foreground/[0.028] p-4">
                  <div className="type-label">Ungrouped tags on songs</div>
                  <div className="flex flex-wrap gap-1.5">
                    {uncategorizedTags.map((tg) => (
                      <div
                        key={tg}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md bg-card px-2.5 text-xs font-medium dark:bg-white/[0.06]"
                      >
                        <span>{tg}</span>
                        <button
                          type="button"
                          onClick={() => void handleAdoptOrphanTag(tg)}
                          className="text-phosphor-ink hover:underline"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => void onRenameOrDeleteTag(tg, null)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Remove ${tg}`}
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  className="studio-chip h-7"
                  onClick={() =>
                    void onUpdateSettings({
                      ...settings,
                      tag_categories: DEFAULT_STUDIO_SETTINGS.tag_categories,
                    })
                  }
                >
                  Restore starter tags
                </button>
                {settings.tag_categories.length > 0 && (
                  <button
                    type="button"
                    className="studio-chip h-7"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        tag_categories: [],
                      })
                    }
                  >
                    Clear groups
                  </button>
                )}
              </div>
            </>
          )}

          {/* SECTION 2: ANALYSIS & AUDIO */}
          {activeSection === "analysis" && (
            <div className="flex flex-col gap-4">
              <h2 className="type-title">Track analysis & playback</h2>

              <div className="flex flex-col divide-y divide-border rounded-xl border border-border">
                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Waveform color style</span>
                    <SettingHint text="RGB (Rekordbox & Serato Red bass, Green mids, Blue highs), 3Band (CDJ-3000 stacked Blue, Amber & White), or classic CDJ Blue." />
                  </div>
                  <SegmentedControl size="sm">
                    {(
                      [
                        ["rgb", "RGB"],
                        ["3band", "3Band"],
                        ["blue", "Blue"],
                      ] as [WaveformColorMode, string][]
                    ).map(([mode, label]) => (
                      <SegmentedControlItem
                        key={mode}
                        active={(settings.waveform_style ?? "rgb") === mode}
                        onClick={() =>
                          void onUpdateSettings({ ...settings, waveform_style: mode })
                        }
                      >
                        {label}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <span className="type-body font-medium">Musical key format</span>
                  <SegmentedControl size="sm">
                    {(
                      [
                        ["both", "8A Am"],
                        ["camelot", "8A"],
                        ["musical", "Am"],
                      ] as [KeyDisplayMode, string][]
                    ).map(([mode, label]) => (
                      <SegmentedControlItem
                        key={mode}
                        active={settings.key_display === mode}
                        onClick={() => void onUpdateSettings({ ...settings, key_display: mode })}
                      >
                        {label}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Default beatgrid analyzer</span>
                    <SettingHint text="Electronic locks a steady club tempo; Fluid tracks live tempo drift on vinyl rips, disco, and acoustic drums." />
                  </div>
                  <SegmentedControl size="sm">
                    <SegmentedControlItem
                      active={settings.default_grid_mode === "electronic"}
                      onClick={() =>
                        void onUpdateSettings({ ...settings, default_grid_mode: "electronic" })
                      }
                    >
                      Electronic
                    </SegmentedControlItem>
                    <SegmentedControlItem
                      active={settings.default_grid_mode === "fluid"}
                      onClick={() =>
                        void onUpdateSettings({ ...settings, default_grid_mode: "fluid" })
                      }
                    >
                      Vinyl & live
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <span className="type-body font-medium">Auto-place markers on import</span>
                  <SegmentedControl size="sm">
                    {(
                      [
                        ["beat1", "First beat"],
                        ["phrases", "Phrases + end loop"],
                        ["none", "None"],
                      ] as const
                    ).map(([mode, label]) => (
                      <SegmentedControlItem
                        key={mode}
                        active={settings.auto_cue_on_import === mode}
                        onClick={() =>
                          void onUpdateSettings({ ...settings, auto_cue_on_import: mode })
                        }
                      >
                        {label}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <span className="type-body font-medium">Snap jump points to beat</span>
                  <CossSwitch
                    checked={settings.quantize_snap_default}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, quantize_snap_default: Boolean(v) })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Preview loudness matching</span>
                    <SettingHint text="Balances quiet vinyl rips and loud club masters cleanly during preview with zero limiter pumping." />
                  </div>
                  <CossSwitch
                    checked={settings.preview_headroom_match}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, preview_headroom_match: Boolean(v) })
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: USB & CDJ EXPORT */}
          {activeSection === "usb" && (
            <div className="flex flex-col gap-4">
              <h2 className="type-title">USB & CDJ export</h2>

              <div className="flex flex-col divide-y divide-border rounded-xl border border-border">
                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <span className="type-body font-medium">Default USB label</span>
                  <Input
                    value={settings.default_usb_name}
                    onChange={(e) =>
                      void onUpdateSettings({ ...settings, default_usb_name: e.target.value })
                    }
                    className="h-8 w-44 shrink-0 border-transparent bg-foreground/[0.045] text-xs font-medium"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Support older club players</span>
                    <SettingHint text="Automatically converts Bandcamp/DAW extensible WAVs, 88.2/96 kHz masters, and FLACs to universal 44.1 kHz 16-bit PCM WAV." />
                  </div>
                  <CossSwitch
                    checked={settings.usb_convert_for_older_cdjs}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({
                        ...settings,
                        usb_convert_for_older_cdjs: Boolean(v),
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Match song loudness on USB</span>
                    <SettingHint text="True-Peak-safe (-1.0 dBTP) gain normalization so quiet masters play evenly on club mixers without clipping." />
                  </div>
                  <CossSwitch
                    checked={settings.usb_match_loudness}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, usb_match_loudness: Boolean(v) })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Include OneLibrary database</span>
                    <SettingHint text="Writes both classic export.pdb (CDJ-2000NXS2 / CDJ-3000) and encrypted OneLibrary (XDJ-AZ / Opus-Quad / CDJ-3000X) onto the same drive." />
                  </div>
                  <CossSwitch
                    checked={settings.usb_include_onelibrary}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, usb_include_onelibrary: Boolean(v) })
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTION 4: LIBRARY & APPEARANCE */}
          {activeSection === "library" && (
            <div className="flex flex-col gap-4">
              <h2 className="type-title">Library & appearance</h2>

              <div className="flex flex-col divide-y divide-border rounded-xl border border-border">
                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <span className="type-body font-medium">Theme</span>
                  <SegmentedControl size="sm">
                    <SegmentedControlItem active={isDark} onClick={() => onSetTheme(true)}>
                      <Moon className="size-3.5" />
                      <span>Dark</span>
                    </SegmentedControlItem>
                    <SegmentedControlItem active={!isDark} onClick={() => onSetTheme(false)}>
                      <Sun className="size-3.5" />
                      <span>Light</span>
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Live Now Playing JSON feed</span>
                    <SettingHint text="Writes live track title, artist, BPM, and key to now-playing.json for OBS overlays and VJ visuals." />
                  </div>
                  <CossSwitch
                    checked={settings.live_now_playing_feed}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, live_now_playing_feed: Boolean(v) })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Relocate moved files & duplicates</span>
                    <SettingHint text="Finds renamed or moved audio files by BLAKE3 audio fingerprint and merges duplicate copies onto lossless masters." />
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={maintainBusy}
                    onClick={() => void onMaintainLibrary()}
                    className="portfolio-secondary h-8 shrink-0 px-3"
                  >
                    Relocate & clean
                  </Button>
                </div>

                <div className="flex items-center justify-between gap-6 px-4 py-3.5">
                  <div className="flex items-center gap-1.5">
                    <span className="type-body font-medium">Library backups</span>
                    <SettingHint text="Export your full collection, jump points, playlists, tags, and track pairs to open JSON or Rekordbox XML." />
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void onExportBackup()}
                      className="portfolio-secondary h-8 px-3"
                    >
                      Save JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => void onExportRekordboxXml()}
                      className="portfolio-secondary h-8 px-3"
                    >
                      Save XML
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
