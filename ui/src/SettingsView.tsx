import React, { useMemo, useState } from "react";
import { ArrowLeft, Check, Moon, Pencil, Plus, Sun, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import {
  DEFAULT_STUDIO_SETTINGS,
  type KeyDisplayMode,
  type StudioSettings,
  type TagCategory,
  type Track,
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

function SettingKey({
  pressed,
  className,
  ...props
}: React.ComponentProps<"button"> & { pressed?: boolean }) {
  return <button type="button" aria-pressed={pressed} className={cn("key", className)} {...props} />;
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

  // Count how many songs use each tag (case-insensitive) + surface any uncategorized song tags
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
      toast.error(`Category “${name}” already exists`);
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
    toast(`Renamed tag “${oldTag}” → “${clean}” across library`);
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
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Top Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-border bg-card px-6 py-3.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to songs</span>
          </button>
          <div>
            <h1 className="type-title">Settings</h1>
          </div>
        </div>

        <div className="keywell" role="tablist" aria-label="Settings sections">
          {(
            [
              ["tags", "Tags"],
              ["analysis", "Analysis & audio"],
              ["usb", "USB & CDJ"],
              ["library", "Library & appearance"],
            ] as const
          ).map(([id, label]) => (
            <SettingKey
              key={id}
              role="tab"
              aria-selected={activeSection === id}
              pressed={activeSection === id}
              onClick={() => setActiveSection(id)}
              className="px-3"
            >
              {label}
            </SettingKey>
          ))}
        </div>
      </header>

      {/* Main Content Scroll */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          {/* SECTION 1: CUSTOM TAG TAXONOMY */}
          {activeSection === "tags" && (
            <>
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="max-w-lg">
                  <h2 className="type-title">Tag groups & My Tags</h2>
                  <p className="type-caption mt-0.5 text-muted-foreground">
                    Define your own DJ tag categories (e.g. Set time, Vibe, Genre, Venue). Tags
                    sync directly to CDJ My Tags, smart lists, and batch tagging.
                  </p>
                </div>

                <form onSubmit={handleAddCategory} className="flex items-center gap-2">
                  <Input
                    placeholder="New group (e.g. Venue)…"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    className="h-8 w-48 text-xs sm:text-[0.8125rem]"
                  />
                  <Button
                    type="submit"
                    flat
                    size="sm"
                    disabled={!newCategoryName.trim()}
                    className="h-8 px-3 text-xs"
                  >
                    <Plus className="size-3.5" />
                    <span>Add group</span>
                  </Button>
                </form>
              </div>

              {settings.tag_categories.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border-strong bg-well px-6 py-10 text-center">
                  <p className="type-body font-medium">No tag groups yet</p>
                  <p className="type-caption max-w-sm text-muted-foreground">
                    Create your own tag groups above, or load the starter club tag groups.
                  </p>
                  <Button
                    variant="outline"
                    flat
                    size="xs"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        tag_categories: DEFAULT_STUDIO_SETTINGS.tag_categories,
                      })
                    }
                  >
                    Load starter tag groups
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5">
                  {settings.tag_categories.map((cat) => {
                    const isEditingTitle = editingCategoryId === cat.id;
                    return (
                      <div
                        key={cat.id}
                        className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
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
                                className="h-7 w-48 text-xs font-semibold"
                              />
                              <Button type="submit" variant="ghost" size="xs">
                                <Check className="size-3.5" />
                              </Button>
                            </form>
                          ) : (
                            <div className="flex items-center gap-2">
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
                                className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-well hover:text-foreground"
                              >
                                <Pencil className="size-3" />
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleDeleteCategory(cat)}
                            aria-label={`Delete group ${cat.name}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" />
                            <span>Remove group</span>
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
                                className="group/tag inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-well ps-2.5 pe-1.5 text-xs font-medium text-foreground"
                              >
                                <button
                                  type="button"
                                  title="Click to rename tag across all songs"
                                  onClick={() => {
                                    setEditingTag({ catId: cat.id, oldTag: tg });
                                    setEditingTagDraft(tg);
                                  }}
                                  className="hover:text-phosphor-ink"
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
                                  title={`Delete “${tg}”`}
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
                              placeholder="+ Add tag…"
                              value={tagDrafts[cat.id] ?? ""}
                              onChange={(e) =>
                                setTagDrafts((prev) => ({ ...prev, [cat.id]: e.target.value }))
                              }
                              className="h-7 w-28 border-dashed bg-transparent px-2 text-xs"
                            />
                            {(tagDrafts[cat.id] ?? "").trim() && (
                              <Button type="submit" variant="outline" flat size="xs">
                                Add
                              </Button>
                            )}
                          </form>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {uncategorizedTags.length > 0 && (
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-well p-4">
                  <div className="type-caption font-semibold">
                    Tags found on songs (not in a group yet)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {uncategorizedTags.map((tg) => (
                      <div
                        key={tg}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium"
                      >
                        <span>{tg}</span>
                        <button
                          type="button"
                          onClick={() => void handleAdoptOrphanTag(tg)}
                          className="text-phosphor-ink hover:underline"
                        >
                          + Save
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

              <div className="flex items-center justify-between border-t border-border pt-3">
                <span className="type-caption text-muted-foreground">
                  Tip: Click any tag name above to rename it across your entire song library.
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        tag_categories: DEFAULT_STUDIO_SETTINGS.tag_categories,
                      })
                    }
                  >
                    Restore starter tags
                  </Button>
                  {settings.tag_categories.length > 0 && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        void onUpdateSettings({
                          ...settings,
                          tag_categories: [],
                        })
                      }
                    >
                      Clear all groups
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}

          {/* SECTION 2: ANALYSIS & AUDIO */}
          {activeSection === "analysis" && (
            <div className="flex flex-col gap-4">
              <div>
                <h2 className="type-title">Track analysis & playback</h2>
                <p className="type-caption mt-0.5 text-muted-foreground">
                  Control how musical keys, beatgrids, jump points, and preview loudness behave.
                </p>
              </div>

              <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Musical key format</div>
                    <p className="type-caption text-muted-foreground">
                      Choose how keys appear in the song table and player header.
                    </p>
                  </div>
                  <div className="keywell shrink-0">
                    {(
                      [
                        ["both", "8A Am (Both)"],
                        ["camelot", "8A (Camelot)"],
                        ["musical", "Am (Musical)"],
                      ] as [KeyDisplayMode, string][]
                    ).map(([mode, label]) => (
                      <SettingKey
                        key={mode}
                        pressed={settings.key_display === mode}
                        onClick={() =>
                          void onUpdateSettings({ ...settings, key_display: mode })
                        }
                        className="px-2.5"
                      >
                        {label}
                      </SettingKey>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Default beatgrid analyzer</div>
                    <p className="type-caption text-muted-foreground">
                      Use Locked for modern club masters, or Fluid for vinyl rips and live drums.
                    </p>
                  </div>
                  <div className="keywell shrink-0">
                    <SettingKey
                      pressed={settings.default_grid_mode === "electronic"}
                      onClick={() =>
                        void onUpdateSettings({ ...settings, default_grid_mode: "electronic" })
                      }
                      className="px-3"
                    >
                      Electronic (Locked)
                    </SettingKey>
                    <SettingKey
                      pressed={settings.default_grid_mode === "fluid"}
                      onClick={() =>
                        void onUpdateSettings({ ...settings, default_grid_mode: "fluid" })
                      }
                      className="px-3"
                    >
                      Vinyl & Live (Fluid)
                    </SettingKey>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Auto-place markers on import</div>
                    <p className="type-caption text-muted-foreground">
                      Automatically prepare jump points and safe outro loops when adding new music.
                    </p>
                  </div>
                  <div className="keywell shrink-0">
                    {(
                      [
                        ["beat1", "First beat"],
                        ["phrases", "Phrases + End loop"],
                        ["none", "None"],
                      ] as const
                    ).map(([mode, label]) => (
                      <SettingKey
                        key={mode}
                        pressed={settings.auto_cue_on_import === mode}
                        onClick={() =>
                          void onUpdateSettings({ ...settings, auto_cue_on_import: mode })
                        }
                        className="px-2.5"
                      >
                        {label}
                      </SettingKey>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Snap jump points to beat</div>
                    <p className="type-caption text-muted-foreground">
                      Quantize saved jump points, bookmarks, and loops to the nearest beat marker.
                    </p>
                  </div>
                  <Switch
                    checked={settings.quantize_snap_default}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, quantize_snap_default: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Clean preview volume matching</div>
                    <p className="type-caption text-muted-foreground">
                      Gently balances quiet and loud masters during auditioning with zero limiter
                      pumping.
                    </p>
                  </div>
                  <Switch
                    checked={settings.preview_headroom_match}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, preview_headroom_match: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: USB & CDJ EXPORT DEFAULTS */}
          {activeSection === "usb" && (
            <div className="flex flex-col gap-4">
              <div>
                <h2 className="type-title">USB & CDJ export defaults</h2>
                <p className="type-caption mt-0.5 text-muted-foreground">
                  Set default compatibility and level-matching rules for your club USB sticks.
                </p>
              </div>

              <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Default USB label</div>
                    <p className="type-caption text-muted-foreground">
                      Shown on CDJ and XDJ player screens when browsing your USB stick.
                    </p>
                  </div>
                  <Input
                    value={settings.default_usb_name}
                    onChange={(e) =>
                      void onUpdateSettings({ ...settings, default_usb_name: e.target.value })
                    }
                    className="h-8 w-44 shrink-0 text-xs font-medium"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Support older club players</div>
                    <p className="type-caption text-muted-foreground">
                      Auto-converts Bandcamp/DAW WAVs, 88.2/96 kHz masters, and FLACs to universal
                      44.1 kHz PCM WAV.
                    </p>
                  </div>
                  <Switch
                    checked={settings.usb_convert_for_older_cdjs}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, usb_convert_for_older_cdjs: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Match song loudness on USB</div>
                    <p className="type-caption text-muted-foreground">
                      Brings up quiet vinyl rips cleanly without clipping so you don’t ride CDJ trim
                      knobs.
                    </p>
                  </div>
                  <Switch
                    checked={settings.usb_match_loudness}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, usb_match_loudness: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">
                      Include OneLibrary alongside classic CDJ database
                    </div>
                    <p className="type-caption text-muted-foreground">
                      Lets the same USB stick play seamlessly on CDJ-2000NXS2, CDJ-3000, XDJ-AZ,
                      Opus-Quad, and CDJ-3000X.
                    </p>
                  </div>
                  <Switch
                    checked={settings.usb_include_onelibrary}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, usb_include_onelibrary: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECTION 4: LIBRARY, APPEARANCE & LIVE FEED */}
          {activeSection === "library" && (
            <div className="flex flex-col gap-4">
              <div>
                <h2 className="type-title">Library, appearance & live feed</h2>
                <p className="type-caption mt-0.5 text-muted-foreground">
                  Manage studio theme, OBS/VJ live track feed, file relocation, and open backups.
                </p>
              </div>

              <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Appearance</div>
                    <p className="type-caption text-muted-foreground">
                      Switch between low-glare club Dark mode and daylight White mode.
                    </p>
                  </div>
                  <div className="keywell shrink-0">
                    <SettingKey
                      pressed={isDark}
                      onClick={() => onSetTheme(true)}
                      className="gap-1.5 px-3"
                    >
                      <Moon className="size-3.5" />
                      <span>Dark</span>
                    </SettingKey>
                    <SettingKey
                      pressed={!isDark}
                      onClick={() => onSetTheme(false)}
                      className="gap-1.5 px-3"
                    >
                      <Sun className="size-3.5" />
                      <span>White</span>
                    </SettingKey>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Live Now Playing JSON feed</div>
                    <p className="type-caption text-muted-foreground">
                      Writes live track metadata to now-playing.json for OBS streams and VJ visuals.
                    </p>
                  </div>
                  <Switch
                    checked={settings.live_now_playing_feed}
                    onCheckedChange={(v) =>
                      void onUpdateSettings({ ...settings, live_now_playing_feed: v })
                    }
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Relocate moved files & duplicates</div>
                    <p className="type-caption text-muted-foreground">
                      Finds renamed songs by BLAKE3 audio fingerprint and merges duplicate copies.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    flat
                    size="sm"
                    loading={maintainBusy}
                    onClick={() => void onMaintainLibrary()}
                    className="shrink-0"
                  >
                    Relocate & clean
                  </Button>
                </div>

                <div className="flex items-center justify-between gap-6 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="type-body font-medium">Open library backups</div>
                    <p className="type-caption text-muted-foreground">
                      Export all songs, jump points, playlists, tags, and track pairs — zero cloud
                      subscription.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="outline" flat size="sm" onClick={() => void onExportBackup()}>
                      Save JSON backup
                    </Button>
                    <Button
                      variant="outline"
                      flat
                      size="sm"
                      onClick={() => void onExportRekordboxXml()}
                    >
                      Save Rekordbox XML
                    </Button>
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
