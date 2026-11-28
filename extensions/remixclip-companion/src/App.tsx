// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 RemixClip
// Vendored from social-media-sniffer@0a68863 (extension/), modified for RemixClip.

import { useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from "react";
import {
  loadData,
  loadOpenPin,
  loadRememberedPlatform,
  type SnifferData,
  type NoteEntry,
  type NoteCard,
} from "./store/sniffer-store";
import type { PlatformKey } from "./types/common";
import {
  DEFAULT_REMIXCLIP_PORT,
  detectRemixclip,
  greetRemixclip,
  loadRemixclipConfig,
  parsePort,
  pingRemixclip,
  portCandidates,
  saveRemixclipConfig,
  sendToRemixclip,
  type RemixclipExportPayload,
} from "./lib/remixclip";

// ── Platform definitions ──

interface PlatformDef {
  key: PlatformKey;
  label: string;
  /** emoji or image path (leading / or . is treated as an image) */
  icon: string;
  color: string;
  /** Dark-mode-safe accent (avoids black-on-black for Douyin / X). */
  darkColor: string;
  enabled: boolean;
}

const PLATFORMS: PlatformDef[] = [
  { key: "xhs", label: "小红书", icon: "/platform-xhs.png", color: "#ff4d5a", darkColor: "#ff6b76", enabled: true },
  { key: "bilibili", label: "B站", icon: "📺", color: "#00a1d6", darkColor: "#38bdf8", enabled: true },
  { key: "douyin", label: "抖音", icon: "🎵", color: "#14161a", darkColor: "#f43f5e", enabled: true },
  { key: "pinterest", label: "Pinterest", icon: "📌", color: "#e60023", darkColor: "#fb7185", enabled: true },
  { key: "youtube", label: "YouTube", icon: "▶️", color: "#ff0033", darkColor: "#f87171", enabled: true },
  { key: "twitter", label: "X", icon: "𝕏", color: "#0f1419", darkColor: "#e5e7eb", enabled: true },
  { key: "instagram", label: "Instagram", icon: "📸", color: "#e1306c", darkColor: "#f472b6", enabled: true },
];

/** Platforms that only ever capture the detail page the user opened, so one note is "the" capture. */
const DETAIL_ONLY_PLATFORMS: PlatformKey[] = ["pinterest", "youtube", "twitter", "instagram"];

const THEME_KEY = "remixclip:companion:theme";

function isImageIcon(icon: string): boolean {
  return icon.startsWith("/") || icon.startsWith(".");
}

function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, "")}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

type TabKey = "explore" | "user";
type MediaFilter = "all" | "video" | "image";
type ToastTone = "success" | "error" | "info";
type ThemeMode = "dark" | "light";

function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const [platform, setPlatform] = useState<PlatformKey>("xhs");
  const [data, setData] = useState<SnifferData | null>(null);
  const [tab, setTab] = useState<TabKey>("explore");
  const [query, setQuery] = useState("");
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedUsers, setSelectedUsers] = useState<Set<string>>(new Set());
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  const [openPin, setOpenPin] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    void loadOpenPin().then(setOpenPin).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadRememberedPlatform()
      .then((last) => {
        if (!cancelled && last) setPlatform(last);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // ── RemixClip connection (port only) ──
  const [port, setPort] = useState<number | null>(null);
  const [portDraft, setPortDraft] = useState(String(DEFAULT_REMIXCLIP_PORT));
  const [linkStatus, setLinkStatus] = useState<"checking" | "online" | "offline">("checking");
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: ToastTone } | null>(null);
  const portRef = useRef<number | null>(null);
  const promptedRef = useRef(false);

  const showToast = useCallback((text: string, tone: ToastTone = "info") => {
    setToast({ text, tone });
  }, []);

  const activePlatform = PLATFORMS.find((p) => p.key === platform)!;
  const activeAccent = theme === "dark" ? activePlatform.darkColor : activePlatform.color;

  const refresh = useCallback(async () => {
    try {
      const d = await loadData(platform);
      setData(d);
    } catch (err) {
      console.error("加载数据失败:", err);
    }
  }, [platform]);

  const checkConnection = useCallback(async (options: { prompt?: boolean; announce?: boolean } = {}) => {
    setChecking(true);
    setLinkStatus("checking");
    setLinkError("");
    const found = await detectRemixclip(portRef.current);
    setChecking(false);
    if (found == null) {
      setLinkStatus("offline");
      if (options.prompt && !promptedRef.current) {
        promptedRef.current = true;
        setLinkOpen(true);
      }
      if (options.announce) {
        showToast(`未检测到 RemixClip（已试 ${portCandidates(portRef.current).join(" / ")}）`, "error");
      }
      return null;
    }
    portRef.current = found;
    setPort(found);
    setPortDraft(String(found));
    setLinkStatus("online");
    setLinkError("");
    promptedRef.current = false;
    await saveRemixclipConfig({ port: found });
    void greetRemixclip(found);
    if (options.announce) showToast(`已连接 RemixClip（端口 ${found}）`, "success");
    return found;
  }, [showToast]);

  useEffect(() => {
    void loadRemixclipConfig().then(async (config) => {
      portRef.current = config.port;
      setPortDraft(String(config.port));
      await checkConnection({ prompt: true });
    });
  }, [checkConnection]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void checkConnection({ prompt: true });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [checkConnection]);

  useEffect(() => {
    if (linkStatus !== "online") return;
    const timer = setInterval(async () => {
      const current = portRef.current;
      if (current == null) return;
      if (await pingRemixclip(current)) {
        void greetRemixclip(current);
        return;
      }
      setLinkStatus("offline");
      setLinkOpen(true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [linkStatus]);

  useEffect(() => {
    if (linkStatus !== "offline") return;
    const timer = setInterval(async () => {
      const found = await detectRemixclip(portRef.current);
      if (found == null) return;
      portRef.current = found;
      setPort(found);
      setPortDraft(String(found));
      setLinkStatus("online");
      setLinkError("");
      promptedRef.current = false;
      await saveRemixclipConfig({ port: found });
      void greetRemixclip(found);
      setLinkOpen(false);
      showToast(`已连接 RemixClip（端口 ${found}）`, "success");
    }, 5_000);
    return () => clearInterval(timer);
  }, [linkStatus, showToast]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Esc closes the connection modal
  useEffect(() => {
    if (!linkOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLinkOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [linkOpen]);

  useEffect(() => {
    const channel = chrome.runtime.connect({ name: "sidepanel" });
    refresh();
    const listener = (msg: { type?: string; platform?: PlatformKey }) => {
      if (msg.type === "SNIFFER_UPDATED") {
        if (!msg.platform || msg.platform === platform) refresh();
        if (msg.platform === "pinterest") void loadOpenPin().then(setOpenPin).catch(() => {});
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      channel.disconnect();
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, [refresh, platform]);

  // ── Notes grouped by tab ──

  const exploreNotes = useMemo(() => {
    if (!data) return [];
    if (platform === "pinterest") {
      return Object.values(data.notes)
        .filter((n) => n.source === "note_detail")
        .sort((a, b) => (b.time || 0) - (a.time || 0));
    }
    return Object.values(data.notes)
      .filter((n) => n.source === "explore" || n.source === "note_detail")
      .sort((a, b) => (b.time || 0) - (a.time || 0));
  }, [data, platform, openPin]);

  const userNotes = useMemo(() => {
    if (!data) return [];
    return Object.values(data.notes)
      .filter((n) => n.source === "user")
      .sort((a, b) => (b.time || 0) - (a.time || 0));
  }, [data]);

  const userCards = useMemo(() => {
    if (!data) return [];
    return data.noteCards.filter((c) => c.source_user_id);
  }, [data]);

  const userGroups = useMemo(() => {
    if (!data) return [];
    const allUserIds = new Set<string>();
    userNotes.forEach((n) => n.source_user_id && allUserIds.add(n.source_user_id));
    userCards.forEach((c) => c.source_user_id && allUserIds.add(c.source_user_id));

    return Array.from(allUserIds).map((uid) => {
      const profile = data.userProfiles[uid];
      const notes = userNotes.filter((n) => n.source_user_id === uid);
      const cards = userCards.filter((c) => c.source_user_id === uid);
      return {
        user_id: uid,
        user_name: profile?.user_name || notes[0]?.author || cards[0]?.author || uid.slice(0, 8),
        notes,
        cards,
        total: notes.length + cards.length,
      };
    }).sort((a, b) => b.total - a.total);
  }, [data, userNotes, userCards]);

  // ── Search & media filter ──
  const normalizedQuery = query.trim().toLowerCase();

  const filterNote = useCallback(
    (note: NoteEntry) => {
      if (mediaFilter === "video" && note.type !== "video") return false;
      if (mediaFilter === "image" && note.type === "video") return false;
      if (!normalizedQuery) return true;
      const haystack = [note.title, note.desc, note.author, ...(note.tags ?? [])]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    },
    [mediaFilter, normalizedQuery],
  );

  const visibleExploreNotes = useMemo(() => exploreNotes.filter(filterNote), [exploreNotes, filterNote]);

  const visibleUserGroups = useMemo(() => {
    if (!normalizedQuery) return userGroups;
    return userGroups.filter((g) => g.user_name.toLowerCase().includes(normalizedQuery));
  }, [userGroups, normalizedQuery]);

  const expandedGroup = useMemo(
    () => (expandedUser ? userGroups.find((g) => g.user_id === expandedUser) ?? null : null),
    [userGroups, expandedUser],
  );

  const visibleExpandedNotes = useMemo(
    () => (expandedGroup ? expandedGroup.notes.filter(filterNote) : []),
    [expandedGroup, filterNote],
  );

  // ── Selection logic ──

  useEffect(() => {
    if (platform !== "pinterest" || !openPin) return;
    if (!data?.notes[openPin]) return;
    setSelected((prev) => (prev.size === 1 && prev.has(openPin) ? prev : new Set([openPin])));
  }, [platform, openPin, data]);

  const lastTopNote = useRef<Partial<Record<PlatformKey, string>>>({});
  useEffect(() => {
    if (!DETAIL_ONLY_PLATFORMS.includes(platform)) return;
    const top = exploreNotes[0]?.note_id;
    if (!top || lastTopNote.current[platform] === top) return;
    lastTopNote.current[platform] = top;
    setSelected(new Set([top]));
  }, [platform, exploreNotes]);

  const isUserListMode = tab === "user" && !expandedUser;

  const currentNoteIds = useMemo(() => {
    if (tab === "explore") return visibleExploreNotes.map((n) => n.note_id);
    if (tab === "user" && expandedUser) return visibleExpandedNotes.map((n) => n.note_id);
    return [];
  }, [tab, visibleExploreNotes, expandedUser, visibleExpandedNotes]);

  const currentUserIds = useMemo(() => visibleUserGroups.map((g) => g.user_id), [visibleUserGroups]);

  const commentCount = useMemo(() => {
    if (!data) return 0;
    return currentNoteIds.reduce((acc, id) => acc + (data.comments[id]?.length ?? 0), 0);
  }, [data, currentNoteIds]);

  const allSelected = isUserListMode
    ? currentUserIds.length > 0 && currentUserIds.every((id) => selectedUsers.has(id))
    : currentNoteIds.length > 0 && currentNoteIds.every((id) => selected.has(id));

  const selectionCount = isUserListMode ? selectedUsers.size : selected.size;

  const toggleAll = () => {
    if (isUserListMode) {
      const next = new Set(selectedUsers);
      if (allSelected) currentUserIds.forEach((id) => next.delete(id));
      else currentUserIds.forEach((id) => next.add(id));
      setSelectedUsers(next);
    } else {
      const next = new Set(selected);
      if (allSelected) currentNoteIds.forEach((id) => next.delete(id));
      else currentNoteIds.forEach((id) => next.add(id));
      setSelected(next);
    }
  };

  const toggleOne = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const toggleUser = (userId: string) => {
    const next = new Set(selectedUsers);
    if (next.has(userId)) next.delete(userId);
    else next.add(userId);
    setSelectedUsers(next);
  };

  const buildExportPayload = useCallback(
    (singleNoteId?: string): { payload: RemixclipExportPayload; filename: string } | null => {
      if (!data) return null;
      const exportedAt = new Date().toISOString();
      const date = exportedAt.slice(0, 10);

      if (singleNoteId) {
        const note = data.notes[singleNoteId];
        if (!note) return null;
        const comments: Record<string, unknown> = {};
        if (data.comments[singleNoteId]) comments[singleNoteId] = data.comments[singleNoteId];
        return {
          payload: {
            platform,
            notes: [note],
            comments,
            exported_count: 1,
            exported_at: exportedAt,
          },
          filename: `${platform}-${singleNoteId}-${date}.json`,
        };
      }

      if (isUserListMode && selectedUsers.size > 0) {
        const exportUsers = userGroups
          .filter((g) => selectedUsers.has(g.user_id))
          .map((g) => {
            const comments: Record<string, unknown> = {};
            for (const note of g.notes) {
              if (data.comments[note.note_id]) comments[note.note_id] = data.comments[note.note_id];
            }
            return {
              user_id: g.user_id,
              user_name: g.user_name,
              notes: g.notes,
              cards: g.cards,
              comments,
            };
          });

        return {
          payload: {
            platform,
            users: exportUsers,
            exported_count: exportUsers.length,
            exported_at: exportedAt,
          },
          filename: `${platform}-users-${date}.json`,
        };
      }

      if (selected.size === 0) return null;

      const exportNotes: NoteEntry[] = [];
      const exportComments: Record<string, unknown> = {};

      for (const id of selected) {
        const note = data.notes[id];
        if (note) exportNotes.push(note);
        if (data.comments[id]) exportComments[id] = data.comments[id];
      }

      return {
        payload: {
          platform,
          notes: exportNotes,
          comments: exportComments,
          exported_count: exportNotes.length,
          exported_at: exportedAt,
        },
        filename: `${platform}-${tab}-${date}.json`,
      };
    },
    [data, selected, selectedUsers, isUserListMode, userGroups, tab, platform],
  );

  const sendPayload = useCallback(
    async (built: { payload: RemixclipExportPayload; filename: string } | null) => {
      if (!built) return;
      const current = portRef.current;
      if (linkStatus !== "online" || current == null) {
        setLinkError("");
        setLinkOpen(true);
        showToast("尚未连接 RemixClip：连接后即可直接推送到素材库（离线期间采集不会丢失）", "info");
        return;
      }

      setSending(true);
      setToast(null);
      try {
        const result = await sendToRemixclip(current, built.payload);
        showToast(`已发送到 RemixClip：${result.itemCount} 条（新增 ${result.created}，更新 ${result.updated}）`, "success");
      } catch (err) {
        const message = err instanceof Error ? err.message : "发送失败";
        showToast(message, "error");
        if (message.includes("连不上")) {
          setLinkStatus("offline");
          setLinkError(message);
          setLinkOpen(true);
        }
      } finally {
        setSending(false);
      }
    },
    [linkStatus, showToast],
  );

  const handleExport = useCallback(async () => {
    await sendPayload(buildExportPayload());
  }, [buildExportPayload, sendPayload]);

  const handleQuickSend = useCallback(
    async (noteId: string) => {
      if (sending) return;
      await sendPayload(buildExportPayload(noteId));
    },
    [buildExportPayload, sendPayload, sending],
  );

  const handleDownload = useCallback(() => {
    const built = buildExportPayload();
    if (!built) return;
    const json = JSON.stringify(built.payload, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = built.filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${built.filename}`, "success");
  }, [buildExportPayload, showToast]);

  const handleConnect = useCallback(async () => {
    const parsed = parsePort(portDraft);
    if (parsed == null) {
      setLinkError(`请输入 1–65535 之间的端口号（当前：${portDraft.trim() || "空"}）`);
      return;
    }
    setChecking(true);
    setLinkError("");
    const online = await pingRemixclip(parsed);
    setChecking(false);
    if (!online) {
      setLinkStatus("offline");
      setLinkError(`端口 ${parsed} 上未检测到 RemixClip，请确认应用已启动且端口号一致`);
      return;
    }
    portRef.current = parsed;
    setPort(parsed);
    setLinkStatus("online");
    setLinkOpen(false);
    promptedRef.current = false;
    await saveRemixclipConfig({ port: parsed });
    await greetRemixclip(parsed);
    showToast(`已连接 RemixClip（端口 ${parsed}）`, "success");
  }, [portDraft, showToast]);

  const executeClear = useCallback(async () => {
    setConfirmClear(false);
    await chrome.runtime.sendMessage({ type: "SNIFFER_CLEAR", platform });
    setSelected(new Set());
    setSelectedUsers(new Set());
    setExpandedUser(null);
    setQuery("");
    setMediaFilter("all");
    await refresh();
    showToast(`已清空 ${activePlatform.label} 采集记录`, "info");
  }, [activePlatform.label, platform, refresh, showToast]);

  const hasAnyData = tab === "explore" ? exploreNotes.length > 0 : userGroups.length > 0;
  const showMediaPills = tab === "explore" || Boolean(expandedUser);

  return (
    <div className="rc-root">
      {/* ── Left platform rail ── */}
      <aside className="rc-rail" aria-label="平台切换">
        <div className="rc-rail-list">
          {PLATFORMS.map((p) => {
            const active = platform === p.key;
            const tileAccent = theme === "dark" ? p.darkColor : p.color;
            return (
              <button
                key={p.key}
                type="button"
                className="rc-tile"
                aria-current={active ? "true" : undefined}
                title={p.enabled ? p.label : `${p.label}（即将支持）`}
                style={{ "--tile-accent": tileAccent } as CSSProperties}
                onClick={() => {
                  if (!p.enabled || p.key === platform) return;
                  setPlatform(p.key);
                  setSelected(new Set());
                  setSelectedUsers(new Set());
                  setExpandedUser(null);
                  setQuery("");
                  setMediaFilter("all");
                  setConfirmClear(false);
                  setTab("explore");
                }}
                disabled={!p.enabled}
              >
                {isImageIcon(p.icon) ? (
                  <img src={p.icon} alt={p.label} className="rc-tile-img" />
                ) : (
                  <span className="rc-tile-icon">{p.icon}</span>
                )}
                <span className="rc-tile-label">{p.label}</span>
              </button>
            );
          })}
        </div>

        <div className="rc-rail-footer">
          <button
            type="button"
            className="rc-theme-btn"
            title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            aria-label={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </aside>

      {/* ── Right main content ── */}
      <main className="rc-main">
        {/* Header */}
        <header className="rc-header">
          <div className="rc-header-left">
            {isImageIcon(activePlatform.icon) ? (
              <img src={activePlatform.icon} alt={activePlatform.label} className="rc-header-img" />
            ) : (
              <span className="rc-header-icon">{activePlatform.icon}</span>
            )}
            <span className="rc-header-title">{activePlatform.label}</span>
          </div>
          <div className="rc-header-right">
            <button
              type="button"
              className="rc-bridge-pill"
              title={
                linkStatus === "online" && port
                  ? `已连接 RemixClip · 端口 ${port}`
                  : "连接 RemixClip（自动检测端口）"
              }
              onClick={() => {
                setLinkOpen(true);
                if (linkStatus !== "online") void checkConnection({ prompt: false });
              }}
            >
              <span
                className={`rc-dot ${
                  linkStatus === "online"
                    ? "rc-dot--online"
                    : linkStatus === "checking"
                      ? "rc-dot--checking"
                      : ""
                }`}
              />
              {linkStatus === "online" && port ? `:${port}` : "未连接"}
            </button>
          </div>
        </header>

        {/* Tabs */}
        <div className="rc-tabs" role="tablist">
          {([
            ["explore", "发现", exploreNotes.length],
            ["user", "博主", userGroups.length],
          ] as [TabKey, string, number][]).map(([key, label, count]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`rc-tab ${active ? "rc-tab--active" : ""}`}
                style={active ? ({ "--tab-accent": activeAccent } as CSSProperties) : undefined}
                onClick={() => {
                  setTab(key);
                  setExpandedUser(null);
                  setConfirmClear(false);
                }}
              >
                <span>{label}</span>
                <span className="rc-tab-count">{count}</span>
              </button>
            );
          })}
        </div>

        {/* Search & Filter */}
        {hasAnyData && (
          <div className="rc-filter-bar">
            <label className="rc-search-wrap">
              <SearchIcon />
              <input
                type="text"
                className="rc-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isUserListMode ? "搜索博主名称…" : "搜索标题、文案、作者、标签…"}
                aria-label="搜索采集内容"
              />
              {query && (
                <button
                  type="button"
                  className="rc-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery("")}
                >
                  <XIcon size={12} />
                </button>
              )}
            </label>

            {showMediaPills && (
              <div className="rc-filter-row">
                <div className="rc-pills" role="group" aria-label="内容类型筛选">
                  {([
                    ["all", "全部"],
                    ["video", "视频"],
                    ["image", "图文"],
                  ] as [MediaFilter, string][]).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`rc-pill ${mediaFilter === key ? "rc-pill--active" : ""}`}
                      onClick={() => setMediaFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {(query || mediaFilter !== "all") && (
                  <span style={{ fontSize: 10.5, color: "var(--rc-fg-muted)" }}>
                    匹配 {currentNoteIds.length} 条
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Selection toolbar */}
        {(isUserListMode ? currentUserIds.length > 0 : currentNoteIds.length > 0) && (
          <div className="rc-toolbar">
            <label className="rc-check-label">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleAll}
                className="rc-checkbox"
              />
              <span>全选</span>
            </label>
            <span className="rc-selected-meta">
              已选 {selectionCount} {isUserListMode ? "位博主" : "条"}
              {!isUserListMode && commentCount > 0 && ` · ${commentCount} 条评论`}
            </span>
          </div>
        )}

        {/* Content list */}
        <div className="rc-list">
          {tab === "explore" && (
            exploreNotes.length === 0 ? (
              <EmptyState
                title={`浏览${activePlatform.label}时自动采集`}
                hint="保持侧边栏开启或正常浏览页面，捕获的素材会自动出现在这里。"
              />
            ) : visibleExploreNotes.length === 0 ? (
              <EmptyState
                title="没有匹配的采集结果"
                hint="试试更换关键词或切回「全部」类型筛选。"
              />
            ) : (
              visibleExploreNotes.map((note) => (
                <NoteItem
                  key={note.note_id}
                  note={note}
                  checked={selected.has(note.note_id)}
                  commentCount={data?.comments[note.note_id]?.length || 0}
                  onToggle={() => toggleOne(note.note_id)}
                  onQuickSend={() => void handleQuickSend(note.note_id)}
                  sending={sending}
                  accentColor={activeAccent}
                />
              ))
            )
          )}

          {tab === "user" && (
            userGroups.length === 0 ? (
              <EmptyState
                title="浏览博主主页时自动采集"
                hint="打开创作者个人主页并滚动浏览，作品会按博主自动归类。"
              />
            ) : expandedUser && expandedGroup ? (
              <>
                <button
                  type="button"
                  className="rc-back-btn"
                  onClick={() => setExpandedUser(null)}
                >
                  <ArrowLeftIcon />
                  <span>返回博主列表 · @{expandedGroup.user_name}</span>
                </button>
                {expandedGroup.notes.length === 0 ? (
                  <EmptyState
                    title="该博主暂无详情数据"
                    hint={`当前已采集 ${expandedGroup.cards.length} 张主页卡片，可在博主列表中勾选导出。`}
                  />
                ) : visibleExpandedNotes.length === 0 ? (
                  <EmptyState title="没有匹配的笔记" hint="试试清空搜索或切换筛选条件。" />
                ) : (
                  visibleExpandedNotes.map((note) => (
                    <NoteItem
                      key={note.note_id}
                      note={note}
                      checked={selected.has(note.note_id)}
                      commentCount={data?.comments[note.note_id]?.length || 0}
                      onToggle={() => toggleOne(note.note_id)}
                      onQuickSend={() => void handleQuickSend(note.note_id)}
                      sending={sending}
                      accentColor={activeAccent}
                    />
                  ))
                )}
              </>
            ) : visibleUserGroups.length === 0 ? (
              <EmptyState title="没有匹配的博主" hint="试试更换搜索关键词。" />
            ) : (
              visibleUserGroups.map((group) => (
                <UserGroupCard
                  key={group.user_id}
                  group={group}
                  checked={selectedUsers.has(group.user_id)}
                  onToggle={() => toggleUser(group.user_id)}
                  onClick={() => setExpandedUser(group.user_id)}
                  accentColor={activeAccent}
                />
              ))
            )
          )}
        </div>

        {/* Inline clear confirmation */}
        {confirmClear && (
          <div className="rc-confirm-bar" role="alert">
            <span>清空 {activePlatform.label} 全部记录？</span>
            <div className="rc-confirm-actions">
              <button type="button" className="rc-btn-xs" onClick={() => setConfirmClear(false)}>
                取消
              </button>
              <button type="button" className="rc-btn-xs rc-btn-xs--danger" onClick={() => void executeClear()}>
                确认清空
              </button>
            </div>
          </div>
        )}

        {/* Toast status */}
        {toast && (
          <div className={`rc-toast rc-toast--${toast.tone}`} role="status">
            <span className="rc-toast-text">{toast.text}</span>
            <button
              type="button"
              className="rc-toast-close"
              aria-label="关闭提示"
              onClick={() => setToast(null)}
            >
              <XIcon size={12} />
            </button>
          </div>
        )}

        {/* Bottom action bar */}
        <div className="rc-bottom">
          <button
            type="button"
            className="rc-btn-primary"
            onClick={() => void handleExport()}
            disabled={selectionCount === 0 || sending}
          >
            {sending ? (
              <>
                <LoaderIcon />
                <span>发送中…</span>
              </>
            ) : linkStatus === "online" ? (
              <>
                <SendIcon />
                <span>发送到 RemixClip{selectionCount > 0 ? ` (${selectionCount})` : ""}</span>
              </>
            ) : (
              <>
                <LinkIcon />
                <span>连接后发送{selectionCount > 0 ? ` (${selectionCount})` : ""}</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="rc-btn-icon"
            title="导出 JSON 文件"
            aria-label="导出 JSON 文件"
            onClick={handleDownload}
            disabled={selectionCount === 0}
          >
            <DownloadIcon />
          </button>
          <button
            type="button"
            className="rc-btn-icon rc-btn-icon--danger"
            onClick={() => setConfirmClear((v) => !v)}
            disabled={!hasAnyData}
            title="清空当前平台数据"
            aria-label="清空当前平台数据"
          >
            <TrashIcon />
          </button>
        </div>
      </main>

      {/* Connection modal */}
      {linkOpen && (
        <div className="rc-overlay" onClick={() => setLinkOpen(false)}>
          <div className="rc-modal" role="dialog" aria-modal="true" aria-label="连接 RemixClip" onClick={(e) => e.stopPropagation()}>
            <div className="rc-modal-head">
              <div className="rc-modal-title">
                <span
                  className={`rc-dot ${
                    linkStatus === "online"
                      ? "rc-dot--online"
                      : linkStatus === "checking"
                        ? "rc-dot--checking"
                        : ""
                  }`}
                />
                <span>RemixClip 素材库</span>
              </div>
              <button type="button" className="rc-modal-close" onClick={() => setLinkOpen(false)} aria-label="关闭">
                <XIcon size={15} />
              </button>
            </div>

            <p className="rc-modal-help">
              {linkStatus === "online"
                ? "已连接。勾选内容点击「发送到 RemixClip」，封面、文案与评论会直接进入工作台素材库。"
                : "打开插件时会自动探测本机 RemixClip。未检测到时请先启动应用，或填入应用内「设置 → 浏览器插件」显示的端口号。"}
            </p>

            <div className="rc-status-box">
              <span
                className={`rc-dot ${
                  linkStatus === "online"
                    ? "rc-dot--online"
                    : linkStatus === "checking"
                      ? "rc-dot--checking"
                      : ""
                }`}
              />
              <span>
                {checking
                  ? "正在探测本地端口…"
                  : linkStatus === "online"
                    ? `已连接 · 127.0.0.1:${port}`
                    : "未检测到运行中的 RemixClip"}
              </span>
            </div>

            <label className="rc-field-label" htmlFor="remixclip-port">端口号</label>
            <div className="rc-port-row">
              <input
                id="remixclip-port"
                className="rc-input"
                value={portDraft}
                inputMode="numeric"
                maxLength={5}
                spellCheck={false}
                aria-label="端口号"
                placeholder={String(DEFAULT_REMIXCLIP_PORT)}
                onChange={(e) => setPortDraft(e.target.value.replace(/\D/g, "").slice(0, 5))}
                onKeyDown={(e) => { if (e.key === "Enter") void handleConnect(); }}
              />
              <button
                type="button"
                className="rc-btn-primary"
                style={{ flex: "0 0 auto", height: 34, padding: "0 14px" }}
                disabled={checking}
                onClick={() => void handleConnect()}
              >
                {checking ? "检测中…" : "连接"}
              </button>
            </div>
            <p className="rc-modal-hint">
              默认 {DEFAULT_REMIXCLIP_PORT} · 自动探测：{portCandidates(portRef.current).join(" / ")}
            </p>

            {linkError && <p className="rc-modal-error" role="alert">{linkError}</p>}

            <div className="rc-modal-actions">
              {linkStatus === "online" ? (
                <>
                  <button
                    type="button"
                    className="rc-btn-secondary"
                    onClick={() => {
                      if (port) void chrome.tabs.create({ url: `http://127.0.0.1:${port}` });
                    }}
                  >
                    打开工作台
                  </button>
                  <button
                    type="button"
                    className="rc-btn-secondary"
                    onClick={() => void checkConnection({ announce: true })}
                  >
                    重新检测
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="rc-btn-secondary" onClick={() => setLinkOpen(false)}>
                    先离线使用
                  </button>
                  <button
                    type="button"
                    className="rc-btn-secondary"
                    onClick={() => void checkConnection({ announce: true })}
                  >
                    自动检测
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Subcomponents ──

function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rc-empty">
      <div className="rc-empty-icon">
        <RadioIcon />
      </div>
      <p className="rc-empty-title">{title}</p>
      {hint && <p className="rc-empty-hint">{hint}</p>}
    </div>
  );
}

function UserGroupCard({
  group,
  checked,
  onToggle,
  onClick,
  accentColor,
}: {
  group: {
    user_id: string;
    user_name: string;
    notes: NoteEntry[];
    cards: NoteCard[];
    total: number;
  };
  checked: boolean;
  onToggle: () => void;
  onClick: () => void;
  accentColor: string;
}) {
  return (
    <div
      className={`rc-card ${checked ? "rc-card--checked" : ""}`}
      style={{ alignItems: "center", "--card-accent": accentColor } as CSSProperties}
      onClick={onClick}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        onClick={(e) => e.stopPropagation()}
        className="rc-checkbox"
      />
      <div className="rc-user-avatar" style={{ backgroundColor: accentColor }}>
        {group.user_name.slice(0, 1).toUpperCase()}
      </div>
      <div className="rc-user-body">
        <div className="rc-user-name">@{group.user_name}</div>
        <div className="rc-user-meta">
          {group.notes.length > 0 && `${group.notes.length} 篇详情`}
          {group.notes.length > 0 && group.cards.length > 0 && " · "}
          {group.cards.length > 0 && `${group.cards.length} 张卡片`}
        </div>
      </div>
      <span style={{ color: "var(--rc-fg-muted)", flexShrink: 0 }}>
        <ChevronRightIcon />
      </span>
    </div>
  );
}

function NoteItem({
  note,
  checked,
  commentCount,
  onToggle,
  onQuickSend,
  sending,
  accentColor,
}: {
  note: NoteEntry;
  checked: boolean;
  commentCount: number;
  onToggle: () => void;
  onQuickSend: () => void;
  sending: boolean;
  accentColor: string;
}) {
  const [imgBroken, setImgBroken] = useState(false);
  const title = note.title || note.desc?.slice(0, 60) || "(无标题)";
  const time = note.time
    ? new Date(note.time).toLocaleDateString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  const hasVideo = note.type === "video";
  const durationLabel = hasVideo ? formatDuration(note.video?.duration) : "";
  const hasImages = note.images && note.images.some((u) => u);
  const coverUrl = hasImages
    ? note.images.find((u) => u)
    : note.video?.first_frame_fileid
      ? note.video.first_frame_fileid.startsWith("http")
        ? note.video.first_frame_fileid
        : `https://sns-img-bd.xhscdn.com/${note.video.first_frame_fileid}`
      : undefined;

  return (
    <div
      className={`rc-card ${checked ? "rc-card--checked" : ""}`}
      style={{ "--card-accent": accentColor } as CSSProperties}
      onClick={onToggle}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        onClick={(e) => e.stopPropagation()}
        className="rc-checkbox"
        style={{ marginTop: 3 }}
      />

      <div className="rc-cover-wrap">
        {coverUrl && !imgBroken ? (
          <img
            src={coverUrl}
            alt=""
            className="rc-cover-img"
            loading="lazy"
            onError={() => setImgBroken(true)}
          />
        ) : hasVideo ? (
          <VideoIcon />
        ) : (
          <FileTextIcon />
        )}
        {durationLabel && <span className="rc-duration-pill">{durationLabel}</span>}
      </div>

      <div className="rc-card-body">
        <div className="rc-card-title">
          {hasVideo && <span className="rc-video-tag">视频</span>}
          {title}
        </div>
        {note.author && <div className="rc-card-author">@{note.author}</div>}
        <div className="rc-card-meta">
          <span className="rc-meta-item" title="点赞">
            <HeartIcon />
            {formatCompact(note.like_count)}
          </span>
          <span className="rc-meta-item" title="收藏">
            <BookmarkIcon />
            {formatCompact(note.collect_count)}
          </span>
          <span className="rc-meta-item" title="评论">
            <MessageIcon />
            {formatCompact(note.comment_count)}
          </span>
          {commentCount > 0 && <span className="rc-comment-captured">已采 {commentCount}</span>}
        </div>
        <div className="rc-card-foot">
          <span>
            {time}
            {note.ip_location && ` · ${note.ip_location}`}
          </span>
          <button
            type="button"
            className="rc-quick-send"
            disabled={sending}
            title="仅发送这一条到 RemixClip"
            onClick={(e) => {
              e.stopPropagation();
              onQuickSend();
            }}
          >
            <SendIcon size={10} />
            <span>快传</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Inline SVG icons (zero external icon dependency for a tiny bundle) ──

function SendIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" x2="12" y1="15" y2="3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

function XIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function RadioIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
      <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
      <circle cx="12" cy="12" r="2" />
      <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
      <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
    </svg>
  );
}

function VideoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}

function FileTextIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}

function HeartIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </svg>
  );
}

function BookmarkIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
    </svg>
  );
}

function MessageIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function ArrowLeftIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </svg>
  );
}

function LoaderIcon() {
  return (
    <svg className="rc-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

export default App;
