import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Star,
  Archive,
  Trash2,
  Reply,
  ReplyAll,
  Forward,
  Paperclip,
  Download,
  ShieldAlert,
  ShieldCheck,
  FolderInput,
  Mail,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Ban,
  Globe,
  ImageOff,
} from "lucide-react";
import type { EmailMessage, FolderInfo } from "../types";
import { formatFullDate, initials, avatarColor } from "../utils";

// Sandboxed iframe, no allow-scripts -- lets sanitized mail keep <style>
// tags without leaking into the app's own DOM/cascade.
function buildMailSrcDoc(html: string): string {
  return `<!doctype html><html><head><meta charset="utf-8" /><base target="_blank" />
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    color: #1c1c22;
    background: #ffffff;
    word-break: break-word;
    overflow-wrap: break-word;
  }
  img, table { max-width: 100%; height: auto; }
  a { color: #5b5bf5; }
  @media (prefers-color-scheme: dark) {
    body { color: #efeff2; background: #1b1b1f; }
    a { color: #8080ff; }
  }
</style>
</head><body>${html}</body></html>`;
}

function MailHtmlFrame({ html }: { html: string }) {
  // srcDoc, not a blob: URL -- WebKit/mobile Safari has a longstanding bug
  // where blob: URLs loaded as a sandboxed iframe's src silently render
  // blank, which is exactly what showed up as an all-white message view on
  // mobile. srcDoc has none of that cross-context navigation and is
  // universally supported.
  const srcDoc = useMemo(() => buildMailSrcDoc(html), [html]);

  return (
    <iframe
      srcDoc={srcDoc}
      // No allow-same-origin -- mail HTML is attacker-controlled, so the
      // iframe gets a fully opaque, unique origin: no access to this app's
      // cookies, storage, or DOM in either direction. The trade-off is we
      // can no longer read the rendered content's height from here (that
      // requires same-origin access), so this is a capped height with its
      // own scrollbar instead of auto-growing to fit content.
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      title="Message content"
      className="mt-4 w-full border-0"
      style={{ height: "70vh" }}
    />
  );
}

// Lets any message in a thread ask for its remote images without
// threading the callback through every intermediate component.
const ShowImagesContext = createContext<((m: EmailMessage) => void) | null>(null);

function RemoteImagesNotice({ message }: { message: EmailMessage }) {
  const onShowImages = useContext(ShowImagesContext);
  if (!message.remoteContentBlocked || !onShowImages) return null;
  return (
    <div
      className="mt-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
      style={{ borderColor: "var(--border)", color: "var(--text-muted)", background: "var(--bg-hover)" }}
    >
      <ImageOff size={14} />
      <span className="flex-1">
        Remote images are hidden to protect your privacy (they can tell the sender you opened this).
      </span>
      <button
        type="button"
        onClick={() => onShowImages(message)}
        className="rounded-md px-2 py-1 font-medium"
        style={{ color: "var(--accent)" }}
      >
        Show images
      </button>
    </div>
  );
}

function MessageBody({ message }: { message: EmailMessage }) {
  if (message.html) {
    return (
      <>
        <RemoteImagesNotice message={message} />
        <MailHtmlFrame html={message.html} />
      </>
    );
  }
  return (
    <div
      className="mt-4 whitespace-pre-wrap text-sm leading-relaxed"
      style={{ color: "var(--text)" }}
    >
      {message.body}
    </div>
  );
}

function AttachmentChips({
  message,
  onDownload,
}: {
  message: EmailMessage;
  onDownload: (
    messageId: string,
    attachmentIndex: number,
    filename: string,
  ) => void;
}) {
  if (!message.attachments || message.attachments.length === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {message.attachments.map((attachment) => (
        <button
          key={attachment.index}
          onClick={() =>
            onDownload(message.id, attachment.index, attachment.name)
          }
          className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition hover:opacity-80"
          style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}
          title={`Download ${attachment.name}`}
        >
          <Paperclip size={16} />
          <span className="font-medium" style={{ color: "var(--text)" }}>
            {attachment.name}
          </span>
          <span style={{ color: "var(--text-faint)" }}>{attachment.size}</span>
          <Download size={15} />
        </button>
      ))}
    </div>
  );
}

function ThreadCard({
  message,
  expanded,
  onToggle,
  onDownloadAttachment,
}: {
  message: EmailMessage;
  expanded: boolean;
  onToggle: () => void;
  onDownloadAttachment: (
    messageId: string,
    attachmentIndex: number,
    filename: string,
  ) => void;
}) {
  return (
    <div
      className="mb-3 overflow-hidden rounded-xl border"
      style={{ borderColor: "var(--border)" }}
    >
      <button
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        {expanded ? (
          <ChevronDown
            size={16}
            className="shrink-0"
            style={{ color: "var(--text-faint)" }}
          />
        ) : (
          <ChevronRight
            size={16}
            className="shrink-0"
            style={{ color: "var(--text-faint)" }}
          />
        )}
        <div
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
          style={{ background: avatarColor(message.from.email) }}
        >
          {initials(message.from.name)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className="truncate text-sm font-semibold"
              style={{ color: "var(--text)" }}
            >
              {message.from.name}
            </span>
            <span
              className="shrink-0 text-xs"
              style={{ color: "var(--text-faint)" }}
            >
              {formatFullDate(message.date)}
            </span>
          </div>
          {!expanded && (
            <p
              className="truncate text-xs"
              style={{ color: "var(--text-faint)" }}
            >
              {message.preview || message.body}
            </p>
          )}
        </div>
      </button>
      {expanded && (
        <div className="px-4 pb-4 pl-11">
          <MessageBody message={message} />
          <AttachmentChips
            message={message}
            onDownload={onDownloadAttachment}
          />
        </div>
      )}
    </div>
  );
}

interface ReadingPaneProps {
  message: EmailMessage | null;
  folders: FolderInfo[];
  onToggleStar: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onMarkSpam: (id: string) => void;
  onMarkNotSpam: (id: string) => void;
  onBlockSender: (message: EmailMessage) => void;
  onBlockDomain: (message: EmailMessage) => void;
  isSpamFolder: boolean;
  onMoveTo: (id: string, path: string) => void;
  onDownloadAttachment: (
    messageId: string,
    attachmentIndex: number,
    filename: string,
  ) => void;
  onReply: (
    message: EmailMessage,
    mode: "reply" | "replyAll" | "forward",
  ) => void;
  onBack?: () => void;
  onShowImages?: (message: EmailMessage) => void;
}

export function ReadingPane({
  message,
  folders,
  onToggleStar,
  onArchive,
  onDelete,
  onMarkSpam,
  onMarkNotSpam,
  onBlockSender,
  onBlockDomain,
  isSpamFolder,
  onMoveTo,
  onDownloadAttachment,
  onReply,
  onBack,
  onShowImages,
}: ReadingPaneProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const blockMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (message?.threadMessages && message.threadMessages.length > 1) {
      setExpandedIds(new Set([message.id]));
    }
  }, [message?.id, message?.threadMessages]);

  useEffect(() => {
    if (!blockMenuOpen) return;
    function handleClick(e: MouseEvent) {
      if (
        blockMenuRef.current &&
        !blockMenuRef.current.contains(e.target as Node)
      )
        setBlockMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [blockMenuOpen]);

  if (!message) {
    return (
      <div className="hidden flex-1 flex-col items-center justify-center gap-3 md:flex">
        <div
          className="flex h-16 w-16 items-center justify-center rounded-full"
          style={{ background: "var(--bg-hover)" }}
        >
          <Mail size={30} style={{ color: "var(--text-faint)" }} />
        </div>
        <p className="text-sm" style={{ color: "var(--text-faint)" }}>
          Select a message to read
        </p>
      </div>
    );
  }

  const movableFolders = folders.filter((f) => f.id !== "STARRED");
  const thread =
    message.threadMessages && message.threadMessages.length > 1
      ? message.threadMessages
      : null;

  return (
    <ShowImagesContext.Provider value={onShowImages ?? null}>
    <div className="flex flex-1 flex-col overflow-hidden">
      <div
        className="flex items-center gap-1 border-b px-4 py-2.5"
        style={{
          borderColor: "var(--border)",
          background: "var(--bg-elevated)",
        }}
      >
        {onBack && (
          <button
            onClick={onBack}
            className="mr-1 rounded-lg p-2 md:hidden"
            style={{ color: "var(--text-muted)" }}
          >
            <ArrowLeft size={20} />
          </button>
        )}
        <ActionButton
          icon={Archive}
          label="Archive"
          onClick={() => onArchive(message.id)}
        />
        {isSpamFolder ? (
          <ActionButton
            icon={ShieldCheck}
            label="Not spam"
            onClick={() => onMarkNotSpam(message.id)}
          />
        ) : (
          <ActionButton
            icon={ShieldAlert}
            label="Mark as spam"
            onClick={() => onMarkSpam(message.id)}
          />
        )}
        <div className="relative flex items-center" ref={blockMenuRef}>
          <ActionButton
            icon={Ban}
            label="Block"
            onClick={() => setBlockMenuOpen((v) => !v)}
          />
          {blockMenuOpen && (
            <div
              className="absolute left-0 top-full z-10 mt-1 w-44 rounded-xl border py-1 shadow-lg"
              style={{
                background: "var(--bg-elevated)",
                borderColor: "var(--border)",
              }}
            >
              <button
                onClick={() => {
                  setBlockMenuOpen(false);
                  onBlockSender(message);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition hover:opacity-80"
                style={{ color: "var(--text)" }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.background = "var(--bg-hover)")
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = "transparent")
                }
              >
                <Ban size={16} />
                Block sender
              </button>
              <button
                onClick={() => {
                  setBlockMenuOpen(false);
                  onBlockDomain(message);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition hover:opacity-80"
                style={{ color: "var(--text)" }}
                onMouseEnter={(e) =>
                  (e.currentTarget.style.background = "var(--bg-hover)")
                }
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = "transparent")
                }
              >
                <Globe size={16} />
                Block domain
              </button>
            </div>
          )}
        </div>
        <ActionButton
          icon={Trash2}
          label="Delete"
          onClick={() => onDelete(message.id)}
        />
        <div className="relative flex items-center">
          <FolderInput
            size={17}
            className="pointer-events-none absolute left-2"
            style={{ color: "var(--text-muted)" }}
          />
          <select
            value=""
            onChange={(e) => {
              if (e.target.value) onMoveTo(message.id, e.target.value);
            }}
            title="Move to folder"
            className="appearance-none rounded-lg bg-transparent py-2 pl-7 pr-2 text-sm outline-none"
            style={{ color: "var(--text-muted)" }}
          >
            <option value="" disabled>
              Move to...
            </option>
            {movableFolders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
        <div
          className="mx-1 h-5 w-px"
          style={{ background: "var(--border)" }}
        />
        <ActionButton
          icon={Reply}
          label="Reply"
          onClick={() => onReply(message, "reply")}
        />
        <ActionButton
          icon={ReplyAll}
          label="Reply all"
          onClick={() => onReply(message, "replyAll")}
        />
        <ActionButton
          icon={Forward}
          label="Forward"
          onClick={() => onReply(message, "forward")}
        />
        <div className="flex-1" />
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto px-6 py-6">
          <div className="mb-5 flex items-start justify-between gap-4">
            <h1
              className="text-xl font-semibold leading-snug"
              style={{ color: "var(--text)" }}
            >
              {message.subject}
            </h1>
            <button
              onClick={() => onToggleStar(message.id)}
              className="shrink-0 pt-1"
            >
              <Star
                size={20}
                fill={message.starred ? "var(--accent)" : "none"}
                style={{
                  color: message.starred
                    ? "var(--accent)"
                    : "var(--text-faint)",
                }}
              />
            </button>
          </div>

          {thread ? (
            <div className="mt-2">
              {thread.map((m) => (
                <ThreadCard
                  key={m.id}
                  message={m}
                  expanded={expandedIds.has(m.id)}
                  onToggle={() =>
                    setExpandedIds((prev) => {
                      const next = new Set(prev);
                      if (next.has(m.id)) next.delete(m.id);
                      else next.add(m.id);
                      return next;
                    })
                  }
                  onDownloadAttachment={onDownloadAttachment}
                />
              ))}
            </div>
          ) : (
            <>
              <div className="flex items-start gap-3">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                  style={{ background: avatarColor(message.from.email) }}
                >
                  {initials(message.from.name)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span
                      className="text-sm font-semibold"
                      style={{ color: "var(--text)" }}
                    >
                      {message.from.name}
                      <span
                        className="ml-2 text-xs font-normal"
                        style={{ color: "var(--text-faint)" }}
                      >
                        &lt;{message.from.email}&gt;
                      </span>
                    </span>
                    <span
                      className="text-xs"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {formatFullDate(message.date)}
                    </span>
                  </div>
                  <p className="text-xs" style={{ color: "var(--text-faint)" }}>
                    to {message.to.join(", ")}
                  </p>
                  {message.cc && message.cc.length > 0 && (
                    <p
                      className="text-xs"
                      style={{ color: "var(--text-faint)" }}
                    >
                      cc {message.cc.join(", ")}
                    </p>
                  )}
                </div>
              </div>

              <MessageBody message={message} />
              <AttachmentChips
                message={message}
                onDownload={onDownloadAttachment}
              />
            </>
          )}

          <div className="mt-8 flex gap-2">
            <button
              onClick={() => onReply(message, "reply")}
              className="flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition hover:opacity-80"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              <Reply size={17} />
              Reply
            </button>
            <button
              onClick={() => onReply(message, "forward")}
              className="flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition hover:opacity-80"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              <Forward size={17} />
              Forward
            </button>
          </div>
        </div>
      </div>
    </div>
    </ShowImagesContext.Provider>
  );
}

function ActionButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: React.ComponentType<{ size?: number }>;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      className="rounded-lg p-2 transition"
      style={{ color: "var(--text-muted)" }}
      onMouseEnter={(e) =>
        (e.currentTarget.style.background = "var(--bg-hover)")
      }
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
    >
      <Icon size={19} />
    </button>
  );
}
