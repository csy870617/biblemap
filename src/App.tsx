import { useCallback, useEffect, useRef, useState } from 'react'
import MapView from './components/MapView'
import Sidebar from './components/Sidebar'
import DetailPanel from './components/DetailPanel'
import Timeline from './components/Timeline'
import VersePanel from './components/VersePanel'
import { ALL_THEMES, type BibleMapTheme } from './data/maps'

export default function App() {
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [selectedLocId, setSelectedLocId] = useState<string | null>(null)
  const [playPos, setPlayPos] = useState<number | null>(null)
  const [verseRef, setVerseRef] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false) // 모바일 사이드바 드로어
  const [sidebarView, setSidebarView] = useState<'list' | 'detail'>('list') // 목록/상세(재생) 화면 전환
  const [fitRequest, setFitRequest] = useState(0) // "전체 보기"를 누를 때마다 증가 → 지도가 표시 중인 테마 전체로 다시 맞춰짐
  // 이미 선택된 테마·지점을 다시 눌러도(값이 그대로여도) 지도가 그 위치로 돌아오도록, 선택할 때마다 증가
  const [themeRequest, setThemeRequest] = useState(0)
  const [locRequest, setLocRequest] = useState(0)
  const rafRef = useRef<number | null>(null)
  const lastTsRef = useRef<number>(0)
  const endTimeoutRef = useRef<number | null>(null)

  const themes = selectedIds
    .map((id) => ALL_THEMES.find((t) => t.id === id))
    .filter((t): t is BibleMapTheme => t !== undefined)
  const active = ALL_THEMES.find((t) => t.id === activeId) ?? null

  const stopPlay = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    if (endTimeoutRef.current !== null) window.clearTimeout(endTimeoutRef.current)
    endTimeoutRef.current = null
    setPlayPos(null)
  }, [])

  // 단독 보기: 해당 테마만 표시하고 활성화, 상세(재생) 화면으로 전환
  const openTheme = (id: string) => {
    stopPlay()
    setSelectedIds([id])
    setThemeRequest((n) => n + 1)
    setActiveId(id)
    setSelectedLocId(null)
    setSidebarView('detail')
    setMenuOpen(false) // 모바일: 테마를 고르면 지도가 바로 보이도록 드로어를 닫음
  }

  const backToList = () => setSidebarView('list')

  // 핵심지명/성지순례 선택: 상세 화면으로 넘어가지 않고 목록(펼침 상태)에 머문 채 지도에만 표시
  const selectKeyPlace = (id: string) => {
    stopPlay()
    setSelectedIds([id])
    setThemeRequest((n) => n + 1)
    setActiveId(id)
    setSelectedLocId(null)
    setMenuOpen(false) // 모바일: 선택하면 지도가 바로 보이도록 드로어를 닫음
  }

  // 비교 목록 토글
  const toggleCompare = (id: string) => {
    stopPlay()
    if (selectedIds.includes(id)) {
      const next = selectedIds.filter((x) => x !== id)
      if (activeId === id) {
        setActiveId(next[0] ?? null)
        // 이전 테마의 지점 선택이 남아 있으면, 같은 id의 지점을 가진 새 활성 테마로 지도가 엉뚱하게 이동함
        setSelectedLocId(null)
      }
      setSelectedIds(next)
    } else {
      if (!activeId) setActiveId(id)
      setSelectedIds([...selectedIds, id])
    }
  }

  // MapView에 그대로 전달되어 지도 마커의 클릭 핸들러 메모이제이션 근거가 되므로,
  // 재생 중(playPos가 매 프레임 바뀔 때)에도 참조가 바뀌지 않도록 useCallback으로 고정합니다.
  const selectLoc = useCallback(
    (id: string) => {
      stopPlay()
      setSelectedLocId(id)
      setLocRequest((n) => n + 1)
    },
    [stopPlay],
  )

  // 비교 중 특정 테마를 활성으로 전환(지도 마커 클릭 등)
  const activateTheme = useCallback(
    (id: string) => {
      stopPlay()
      setActiveId(id)
      setSelectedLocId(null)
      setSidebarView('detail')
    },
    [stopPlay],
  )

  const play = useCallback(() => {
    if (!active || active.kind !== 'journey') return
    const last = active.locations.length - 1
    if (last <= 0) return
    stopPlay()
    const SPEED = 0.55
    let pos = 0
    setPlayPos(0)
    setSelectedLocId(null)
    setMenuOpen(false) // 모바일: 재생을 누르면 드로어를 닫아 지도가 바로 보이게 함
    lastTsRef.current = 0

    const step = (ts: number) => {
      if (lastTsRef.current === 0) lastTsRef.current = ts
      const dt = (ts - lastTsRef.current) / 1000
      lastTsRef.current = ts
      pos += dt * SPEED
      if (pos >= last) {
        setPlayPos(last)
        rafRef.current = null
        endTimeoutRef.current = window.setTimeout(() => {
          endTimeoutRef.current = null
          setPlayPos(null)
        }, 900)
        return
      }
      setPlayPos(pos)
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
  }, [active, stopPlay])

  useEffect(() => () => stopPlay(), [stopPlay])

  // 드로어가 열려 있을 때 ESC 로 닫기
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  return (
    <div className="app">
      <button
        className="hamburger"
        onClick={() => setMenuOpen((v) => !v)}
        aria-label={menuOpen ? '메뉴 닫기' : '메뉴 열기'}
        aria-expanded={menuOpen}
      >
        {menuOpen ? '✕' : '☰'}
      </button>

      <div className={`scrim${menuOpen ? ' open' : ''}`} onClick={() => setMenuOpen(false)} />

      <aside className={`sidebar${menuOpen ? ' open' : ''}`}>
        {sidebarView === 'detail' && active ? (
          <DetailPanel
            theme={active}
            playPos={playPos}
            selectedLocId={selectedLocId}
            onBack={backToList}
            onPlay={play}
            onStop={stopPlay}
            onShowAll={() => {
              stopPlay()
              setSelectedLocId(null)
              setFitRequest((n) => n + 1)
            }}
            onSelectLoc={selectLoc}
            onOpenVerse={setVerseRef}
          />
        ) : (
          <Sidebar
            activeId={activeId}
            selectedIds={selectedIds}
            onOpenTheme={openTheme}
            onSelectKeyPlace={selectKeyPlace}
            onToggleCompare={toggleCompare}
          />
        )}
      </aside>

      <div className="main">
        <MapView
          themes={themes}
          activeId={activeId}
          selectedLocId={selectedLocId}
          onSelectLoc={selectLoc}
          onSelectTheme={activateTheme}
          playPos={playPos}
          fitRequest={fitRequest}
          themeRequest={themeRequest}
          locRequest={locRequest}
        />
        <Timeline activeId={activeId} selectedIds={selectedIds} onSelect={openTheme} />
      </div>

      <VersePanel refStr={verseRef} onClose={() => setVerseRef(null)} />
    </div>
  )
}
