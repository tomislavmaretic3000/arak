'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession, signIn, signOut } from 'next-auth/react'
import { useRouter, usePathname } from 'next/navigation'
import { useUIStore } from '@/store/ui'
import { useEditorStore, type Theme, type Font, type SizeOption, type SpacingOption } from '@/store/editor'
import { type PaperFormat } from '@/store/format'
import { useFilesStore } from '@/store/files'
import { useFormatStore } from '@/store/format'
import { useDocumentsStore } from '@/store/documents'
import { useDriveStore } from '@/store/drive'
import { saveToFile, loadFromFile } from '@/lib/utils/fileSystem'
import { editorRefs } from '@/store/editorRefs'
import { listDriveFolder, readDriveFile, saveToDrive, type DriveFile } from '@/lib/drive/api'
import { Folder, FileText, ChevronLeft } from 'lucide-react'

// ── Types ─────────────────────────────────────────────────────────────────────

type Level = 'main' | 'open-drive' | 'settings'

/** How many recent documents the main level lists before it starts to crowd. */
const RECENT_LIMIT = 5

// ── Helpers ───────────────────────────────────────────────────────────────────

function dateLabel(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d}d`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function getPreview(content: unknown): string {
  if (!content) return ''
  if (typeof content === 'string') return content.trim()
  function walk(node: Record<string, unknown>): string {
    if (node.type === 'text') return (node.text as string) ?? ''
    return ((node.content as Record<string, unknown>[]) ?? []).map(walk).join('')
  }
  return walk(content as Record<string, unknown>).trim()
}

// ── AppSidebar ────────────────────────────────────────────────────────────────

export function AppSidebar() {
  const { menuOpen, closeMenu } = useUIStore()
  const [level, setLevel] = useState<Level>('main')
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([])
  const [driveLoading, setDriveLoading] = useState(false)
  const [driveError, setDriveError] = useState<string | null>(null)
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([{ id: 'root', name: 'Google Drive' }])
  const [status, setStatus] = useState<string | null>(null)

  const router = useRouter()
  const pathname = usePathname()
  const isWrite = pathname === '/write'

  const { theme, font, fontSize, spacing, focusMode: focusModeStore, typewriterMode, posHighlight, showWordCount, grammarCheck, setTheme, setFont, setFontSize, setSpacing, setFocusMode, setTypewriterMode, setPosHighlight, setShowWordCount, setGrammarCheck } = useEditorStore()
  const writeContent = useEditorStore((s) => s.content)
  const setWriteContent = useEditorStore((s) => s.setContent)
  const writeTitle = useFilesStore((s) => s.title)
  const setWriteTitle = useFilesStore((s) => s.setTitle)
  const formatTitle = useFormatStore((s) => s.title)
  const formatContent = useFormatStore((s) => s.content)
  const paperFormat = useFormatStore((s) => s.paperFormat)
  const setPaperFormat = useFormatStore((s) => s.setPaperFormat)

  const { docs, activeWriteId, activeFormatId, createDoc, setActiveWrite, setActiveFormat } = useDocumentsStore()
  const activeDocId = isWrite ? activeWriteId : activeFormatId
  const { linkFile, getDriveId } = useDriveStore()
  const linkedDriveId = activeDocId ? getDriveId(activeDocId) : null

  const { data: session } = useSession()
  const token = session?.accessToken as string | undefined

  // Reset to the main level once the close animation has finished, so the
  // level swap isn't visible mid-slide. Clearing the timer on re-open keeps a
  // fast close/open from snapping an already-visible panel back to 'main'.
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (menuOpen) {
      if (resetTimer.current) clearTimeout(resetTimer.current)
      return
    }
    resetTimer.current = setTimeout(() => setLevel('main'), 300)
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current)
    }
  }, [menuOpen])

  // ── Actions ───────────────────────────────────────────────────────────────

  const handleNew = useCallback(() => {
    if (isWrite) {
      const doc = createDoc('write')
      useEditorStore.getState().setContent('')
      useFilesStore.getState().setTitle('untitled')
      setActiveWrite(doc.id)
    } else {
      const doc = createDoc('format')
      setActiveFormat(doc.id)
    }
    closeMenu()
  }, [isWrite, createDoc, setActiveWrite, setActiveFormat, closeMenu])

  const handleFormat = useCallback(() => {
    if (isWrite) {
      // Convert plain text to TipTap JSON paragraphs for format mode
      const paragraphs = (writeContent || '').split('\n').map((line) => ({
        type: 'paragraph',
        content: line ? [{ type: 'text', text: line }] : [],
      }))
      const json = { type: 'doc', content: paragraphs }
      useFormatStore.getState().setContent(json)
      useFormatStore.getState().setTitle(writeTitle || 'untitled')
    } else {
      // Extract plain text from TipTap JSON for write mode
      const text = getPreview(formatContent)
      useEditorStore.getState().setContent(text)
      useFilesStore.getState().setTitle(formatTitle || 'untitled')
    }
    router.push(isWrite ? '/format' : '/write')
    closeMenu()
  }, [isWrite, writeContent, writeTitle, formatContent, formatTitle, router, closeMenu])

  const handlePrint = useCallback(() => {
    closeMenu()
    // Small delay so sidebar closes before overlay opens
    setTimeout(() => window.dispatchEvent(new Event('arak:print')), 320)
  }, [closeMenu])

  const handleSaveDevice = useCallback(async () => {
    const title = isWrite ? writeTitle : formatTitle
    const content = isWrite ? writeContent : getPreview(formatContent)
    await saveToFile(content, (title || 'untitled') + '.txt')
    closeMenu()
  }, [isWrite, writeTitle, formatTitle, writeContent, formatContent, closeMenu])

  const handleSaveCloud = useCallback(async () => {
    if (!token) { signIn('google'); return }
    const title = isWrite ? writeTitle : formatTitle
    const content = isWrite ? writeContent : getPreview(formatContent)
    setStatus('saving…')
    try {
      const id = await saveToDrive(token, content, title || 'untitled', linkedDriveId ?? undefined)
      if (activeDocId) linkFile(activeDocId, id, `${title || 'untitled'}.txt`)
      setStatus('saved')
      setTimeout(() => { setStatus(null); closeMenu() }, 1000)
    } catch { setStatus('error'); setTimeout(() => setStatus(null), 2000) }
  }, [token, isWrite, writeTitle, formatTitle, writeContent, formatContent, linkedDriveId, activeDocId, linkFile, closeMenu])

  const handleOpenDevice = useCallback(async () => {
    const result = await loadFromFile()
    if (!result) return
    setWriteContent(result.content)
    setWriteTitle(result.name)
    // If the write editor is already mounted, update it directly.
    // The store update alone doesn't re-trigger setContent in the editor.
    if (editorRefs.write) {
      const paragraphs = result.content.split('\n').map((p) => ({
        type: 'paragraph',
        content: p ? [{ type: 'text', text: p }] : [],
      }))
      editorRefs.write.commands.setContent({ type: 'doc', content: paragraphs })
    }
    router.push('/write')
    closeMenu()
  }, [setWriteContent, setWriteTitle, router, closeMenu])

  const loadFolder = useCallback(async (folderId: string) => {
    if (!token) return
    setDriveLoading(true)
    setDriveError(null)
    try {
      const files = await listDriveFolder(token, folderId)
      setDriveFiles(files)
    } catch (e) { setDriveError((e as Error).message) }
    finally { setDriveLoading(false) }
  }, [token])

  const handleOpenDrive = useCallback(async () => {
    if (!token) { signIn('google'); return }
    setFolderStack([{ id: 'root', name: 'Google Drive' }])
    setLevel('open-drive')
    loadFolder('root')
  }, [token, loadFolder])

  const handleOpenFolder = useCallback((folder: DriveFile) => {
    setFolderStack((prev) => [...prev, { id: folder.id, name: folder.name }])
    loadFolder(folder.id)
  }, [loadFolder])

  const handleFolderBack = useCallback(() => {
    setFolderStack((prev) => {
      const next = prev.slice(0, -1)
      loadFolder(next[next.length - 1].id)
      return next
    })
  }, [loadFolder])

  const handleOpenFile = useCallback(async (file: DriveFile) => {
    if (!token) return
    try {
      const content = await readDriveFile(token, file)
      const name = file.name.replace(/\.txt$/, '')
      setWriteContent(content)
      setWriteTitle(name)
      if (activeDocId) linkFile(activeDocId, file.id, file.name)
      router.push('/write')
      closeMenu()
    } catch (e) { setDriveError((e as Error).message) }
  }, [token, setWriteContent, setWriteTitle, activeDocId, linkFile, router, closeMenu])

  const handleRecent = useCallback((doc: { id: string; mode: string }) => {
    if (doc.mode === 'write') { setActiveWrite(doc.id); router.push('/write') }
    else { setActiveFormat(doc.id); router.push('/format') }
    window.scrollTo({ top: 0, behavior: 'instant' })
    // On a phone the panel covers the document, so get out of the way.
    if (window.innerWidth <= 768) closeMenu()
  }, [setActiveWrite, setActiveFormat, router, closeMenu])

  // ── Derived ───────────────────────────────────────────────────────────────

  const recent = [...docs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RECENT_LIMIT)
  const currentFolder = folderStack[folderStack.length - 1]

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <aside
      id="app-menu"
      className="sb"
      data-open={menuOpen}
      data-lenis-prevent
      aria-label="Menu"
      aria-hidden={!menuOpen}
      // Keeps the off-screen panel out of the tab order while it is closed.
      inert={!menuOpen}
    >
      <div className="sb-inner">

        {/* ── Main level ── */}
        {level === 'main' && (
          <>
            <nav className="sb-section" aria-label="Document">
              <h2 className="sb-label">Document</h2>
              <button className="sb-row" onClick={handleNew}>
                <span className="sb-row-label">New</span>
              </button>
              <div className="sb-row sb-row-static">
                <span className="sb-row-label">Open</span>
                <span className="sb-actions">
                  <button className="sb-action" onClick={handleOpenDevice}>Device</button>
                  <button className="sb-action" onClick={handleOpenDrive}>
                    {session ? 'Cloud' : 'Cloud ↗'}
                  </button>
                </span>
              </div>
              <div className="sb-row sb-row-static">
                <span className="sb-row-label">Save</span>
                <span className="sb-actions">
                  {status
                    ? <span className="sb-action" aria-live="polite">{status}</span>
                    : (
                      <>
                        <button className="sb-action" onClick={handleSaveDevice}>Device</button>
                        <button className="sb-action" onClick={handleSaveCloud}>
                          {session ? 'Cloud' : 'Cloud ↗'}
                        </button>
                      </>
                    )}
                </span>
              </div>
            </nav>

            <div className="sb-section">
              <h2 className="sb-label">{isWrite ? 'Write mode' : 'Format mode'}</h2>
              <button className="sb-row" onClick={handleFormat}>
                <span className="sb-row-label">
                  {isWrite ? 'Switch to Format' : 'Switch to Write'}
                </span>
              </button>
              {!isWrite && (
                <button className="sb-row" onClick={handlePrint}>
                  <span className="sb-row-label">Print / PDF</span>
                </button>
              )}
              <button className="sb-row" onClick={() => setLevel('settings')}>
                <span className="sb-row-label">Settings</span>
              </button>
            </div>

            {recent.length > 0 && (
              <nav className="sb-section" aria-label="Recent documents">
                <h2 className="sb-label">Recent</h2>
                {recent.map((doc) => {
                  const isActive = isWrite
                    ? (doc.mode === 'write' && doc.id === activeWriteId)
                    : (doc.mode === 'format' && doc.id === activeFormatId)
                  return (
                    <button
                      key={doc.id}
                      className="sb-recent"
                      aria-current={isActive}
                      onClick={() => handleRecent(doc)}
                    >
                      <span className="sb-recent-title">{doc.title || 'untitled'}</span>
                      <span className="sb-recent-meta">
                        {doc.mode === 'format' ? 'fmt · ' : ''}{dateLabel(doc.updatedAt)}
                      </span>
                    </button>
                  )
                })}
              </nav>
            )}

            <nav className="sb-section" aria-label="App">
              <hr className="sb-rule" />
              <button className="sb-row" onClick={() => { router.push('/about'); closeMenu() }}>
                <span className="sb-row-label">About</span>
              </button>
              {session?.user?.email && (
                <button className="sb-row" onClick={() => signOut()}>
                  <span className="sb-row-label">Sign out</span>
                  <span className="sb-recent-meta">{session.user.email}</span>
                </button>
              )}
            </nav>
          </>
        )}

        {/* ── Open from Cloud: Drive browser ── */}
        {level === 'open-drive' && (
          <SubLevel
            title={currentFolder.name}
            onBack={folderStack.length > 1 ? handleFolderBack : () => setLevel('main')}
          >
            {driveLoading && <p className="sb-hint">loading…</p>}
            {driveError && <p className="sb-hint">{driveError}</p>}
            {!driveLoading && !driveError && driveFiles.length === 0 && (
              <p className="sb-hint">empty</p>
            )}
            {!driveLoading && driveFiles.map((f) => (
              <DriveRow
                key={f.id}
                file={f}
                isActive={f.id === linkedDriveId}
                onClick={() =>
                  f.mimeType === 'application/vnd.google-apps.folder'
                    ? handleOpenFolder(f)
                    : handleOpenFile(f)
                }
              />
            ))}
          </SubLevel>
        )}

        {/* ── Settings ── */}
        {level === 'settings' && (
          <SubLevel title="Settings" onBack={() => setLevel('main')}>
            <SettingRow label="Text size">
              <PillGroup
                options={[{ value: 'small', label: 'S' }, { value: 'medium', label: 'M' }, { value: 'large', label: 'L' }]}
                value={fontSize}
                onChange={(v) => setFontSize(v as SizeOption)}
              />
            </SettingRow>
            <SettingRow label="Spacing">
              <PillGroup
                options={[{ value: 'small', label: 'Tight' }, { value: 'normal', label: 'Normal' }, { value: 'large', label: 'Loose' }]}
                value={spacing}
                onChange={(v) => setSpacing(v as SpacingOption)}
              />
            </SettingRow>
            <SettingRow label="Type style">
              <PillGroup
                options={[{ value: 'sans', label: 'Sans' }, { value: 'serif', label: 'Serif' }, { value: 'mono', label: 'Mono' }]}
                value={font}
                onChange={(v) => setFont(v as Font)}
              />
            </SettingRow>
            <SettingRow label="Appearance">
              <PillGroup
                options={[{ value: 'light', label: 'Light' }, { value: 'shade', label: 'Shade' }, { value: 'dark', label: 'Dark' }]}
                value={theme}
                onChange={(v) => setTheme(v as Theme)}
              />
            </SettingRow>
            {!isWrite && (
              <SettingRow label="Paper">
                <PillGroup
                  options={[{ value: 'a4', label: 'A4' }, { value: 'letter', label: 'Letter' }, { value: 'none', label: 'Off' }]}
                  value={paperFormat}
                  onChange={(v) => setPaperFormat(v as PaperFormat)}
                />
              </SettingRow>
            )}

            <hr className="sb-rule" />

            <SettingRow label="Highlight paragraph">
              <Toggle value={focusModeStore} onChange={setFocusMode} label="Highlight paragraph" />
            </SettingRow>
            {isWrite && (
              <SettingRow label="Typewriter mode">
                <Toggle value={typewriterMode} onChange={setTypewriterMode} label="Typewriter mode" />
              </SettingRow>
            )}
            <SettingRow label="Mark word classes">
              <Toggle value={posHighlight} onChange={setPosHighlight} label="Mark word classes" />
            </SettingRow>
            <SettingRow label="Word count">
              <Toggle value={showWordCount} onChange={setShowWordCount} label="Word count" />
            </SettingRow>
            <SettingRow label="Grammar check">
              <Toggle value={grammarCheck} onChange={setGrammarCheck} label="Grammar check" />
            </SettingRow>
          </SubLevel>
        )}

      </div>
    </aside>
  )
}

// ── Sub-components ────────────────────────────────────────────────────────────

function SubLevel({
  title,
  onBack,
  children,
}: {
  title: string
  onBack: () => void
  children: React.ReactNode
}) {
  return (
    <div className="sb-section">
      <button className="sb-back" onClick={onBack}>
        <ChevronLeft size={17} strokeWidth={1.75} />
        {title}
      </button>
      {children}
    </div>
  )
}

function DriveRow({
  file,
  isActive,
  onClick,
}: {
  file: DriveFile
  isActive: boolean
  onClick: () => void
}) {
  const isFolder = file.mimeType === 'application/vnd.google-apps.folder'
  const sizeKb = file.size ? `${Math.round(parseInt(file.size) / 1024) || 1} kb` : null
  const time = dateLabel(new Date(file.modifiedTime).getTime())

  return (
    <button className="sb-file" aria-current={isActive} onClick={onClick}>
      <span className="sb-file-icon">
        {isFolder
          ? <Folder size={14} strokeWidth={1.75} />
          : <FileText size={14} strokeWidth={1.75} />
        }
      </span>
      <span className="sb-file-name">{file.name}</span>
      <span className="sb-file-meta">
        {!isFolder && sizeKb ? `${sizeKb} · ` : ''}{time}
      </span>
    </button>
  )
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="sb-setting">
      <span className="sb-setting-label">{label}</span>
      {children}
    </div>
  )
}

function Toggle({
  value,
  onChange,
  label,
}: {
  value: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      className="sb-toggle"
      role="switch"
      aria-checked={value}
      aria-pressed={value}
      aria-label={label}
      onClick={() => onChange(!value)}
    />
  )
}

function PillGroup({
  options,
  value,
  onChange,
}: {
  options: { value: string; label: string }[]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div className="sb-pills">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className="sb-pill"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
