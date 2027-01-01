import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Marker, Polyline, Popup, ZoomControl, useMap, useMapEvent } from 'react-leaflet'
import L from 'leaflet'
import type { BibleMapTheme, LngLat } from '../data/maps'
import type { MapLang } from './MapTilerLayer'

// MapTiler(벡터/maplibre)는 무거우므로 키가 있을 때만 지연 로딩
const MapTilerLayer = lazy(() => import('./MapTilerLayer'))

// MapTiler API 키(선택). 있으면 한글/영문 지명 벡터 지도 사용.
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY
const hasMapTiler = !!MAPTILER_KEY

type MapStyleKind = 'map' | 'satellite'
const STYLE_ID: Record<MapStyleKind, string> = { map: 'streets-v4', satellite: 'hybrid-v4' }

interface Props {
  themes: BibleMapTheme[] // 지도에 표시할 테마들(비교 모드면 여러 개)
  activeId: string | null // 재생/강조 대상 테마
  selectedLocId: string | null
  onSelectLoc: (id: string) => void
  onSelectTheme: (id: string) => void
  playPos: number | null
  fitRequest: number // 값이 바뀔 때마다 표시 중인 테마 전체가 보이도록 지도를 다시 맞춤("전체 보기")
  themeRequest: number // 테마를 고를 때마다 증가(같은 테마를 다시 골라도 그 위치로 이동)
  locRequest: number // 지점을 고를 때마다 증가(같은 지점을 다시 골라도 그 위치로 이동)
}

// 번호 마커(journey)
function pinIcon(num: number, color: string, dim: boolean) {
  return L.divIcon({
    className: '',
    html: `<div class="map-marker${dim ? ' dim' : ''}" style="width:26px;height:26px;background:${color}"><span>${num}</span></div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 26],
    popupAnchor: [0, -26],
  })
}

// 라벨 마커(region). 지도를 확대/축소할 때 배지도 함께 커지고 작아지도록,
// 기준 줌(REGION_LABEL_BASE_ZOOM)을 1배로 두고 그로부터 벗어난 만큼 scale()로 키우거나 줄입니다.
const REGION_LABEL_BASE_ZOOM = 13
function regionLabelScale(zoom: number) {
  return Math.min(1.8, Math.max(0.55, 1.12 ** (zoom - REGION_LABEL_BASE_ZOOM)))
}
function labelIcon(name: string, color: string, dim: boolean, zoom: number) {
  const scale = regionLabelScale(zoom)
  return L.divIcon({
    className: '',
    html: `<div class="region-label${dim ? ' dim' : ''}" style="border-color:${color};--rl-scale:${scale}"><i style="background:${color}"></i>${name}</div>`,
    iconSize: [10, 10],
    iconAnchor: [5, 5],
    popupAnchor: [0, -8],
  })
}

const movingIcon = L.divIcon({
  className: '',
  html: '<div class="moving-dot"></div>',
  iconSize: [16, 16],
  iconAnchor: [8, 8],
})

// 배경 지도의 바다 이름 표기 위에 우리가 직접 덮어 그리는 라벨(안전망).
// 평소에는 MapTilerLayer가 스타일 자체에서 "Sea of Japan"을 "East Sea"로 바꿔 그리므로 쓰이지 않고,
// 스타일 변환에 실패해 배경 지도가 원래 표기로 그려질 때만 별도 마커로 덮어 표시합니다.
const SEA_LABEL_OVERLAYS: { coord: LngLat; text: string }[] = [{ coord: [39.5, 132.5], text: 'East Sea' }]
const SEA_LABEL_BASE_ZOOM = 5
const SEA_LABEL_BASE_SIZE = 13
const SEA_LABEL_MIN_ZOOM = 4 // 이 확대 수준보다 축소하면 라벨을 숨김
function seaLabelFontSize(zoom: number) {
  return Math.min(30, Math.max(9, SEA_LABEL_BASE_SIZE * 1.2 ** (zoom - SEA_LABEL_BASE_ZOOM)))
}
function seaLabelIcon(text: string, fontSize: number) {
  return L.divIcon({
    className: '',
    html: `<div class="sea-label" style="font-size:${fontSize}px">${text}</div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  })
}

// 지도 확대/축소에 맞춰 바다 이름 라벨 글자 크기를 갱신하고, 영어 지도일 때만 표시
function SeaLabelOverlays({ lang }: { lang: MapLang }) {
  const map = useMap()
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvent('zoom', () => setZoom(map.getZoom()))
  if (lang !== 'en' || zoom < SEA_LABEL_MIN_ZOOM) return null
  const fontSize = seaLabelFontSize(zoom)
  return (
    <>
      {SEA_LABEL_OVERLAYS.map((label) => (
        <Marker key={label.text} position={label.coord} icon={seaLabelIcon(label.text, fontSize)} interactive={false} />
      ))}
    </>
  )
}

function lerp(a: LngLat, b: LngLat, t: number): LngLat {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

function positionAt(coords: LngLat[], pos: number): LngLat {
  if (coords.length === 0) return [0, 0]
  if (pos <= 0) return coords[0]
  if (pos >= coords.length - 1) return coords[coords.length - 1]
  const i = Math.floor(pos)
  return lerp(coords[i], coords[i + 1], pos - i)
}

function drawnPath(coords: LngLat[], pos: number | null): LngLat[] {
  if (pos === null) return coords
  const i = Math.floor(pos)
  const head = coords.slice(0, i + 1)
  if (i < coords.length - 1) head.push(positionAt(coords, pos))
  return head
}

function MapController({
  themes,
  activeId,
  selectedLocId,
  playPos,
  fitRequest,
  themeRequest,
  locRequest,
}: Pick<Props, 'themes' | 'activeId' | 'selectedLocId' | 'playPos' | 'fitRequest' | 'themeRequest' | 'locRequest'>) {
  const map = useMap()
  const boundsKey = themes.map((t) => t.id).join(',')
  const active = themes.find((t) => t.id === activeId) ?? null

  // 아래 두 ref로 "사용자가 직접 확대/축소한 적이 있는가"를 추적합니다.
  // - suppressUserZoomRef: 우리가 프로그램적으로 flyTo/fitBounds를 실행하는 동안 발생하는
  //   zoomend를 사용자가 직접 조작한 것으로 착각하지 않도록 억제합니다.
  // - userZoomedRef: 한 번이라도 사용자가 직접 확대/축소했다면 true가 되고, 그 이후로는
  //   핵심지명·성지순례·한국 성지순례를 선택해도 고정 줌으로 되돌리지 않고 사용자가
  //   맞춰둔 줌을 그대로 유지한 채 위치만 이동합니다.
  const suppressUserZoomRef = useRef(false)
  const userZoomedRef = useRef(false)

  useMapEvent('zoomend', () => {
    if (!suppressUserZoomRef.current) userZoomedRef.current = true
  })

  // 프로그램적 이동이 끝나면(moveend) 사용자 확대/축소 감지를 다시 켭니다. setTimeout으로
  // 한 틱 미루는 이유는, 같은 zoomend 이벤트 디스패치 안에서 이 리셋이 먼저 실행돼 버리면
  // 위 useMapEvent 핸들러가 우리 자신의 이동을 "사용자 조작"으로 오인할 수 있기 때문입니다.
  const releaseSuppressionAfterMove = () => {
    map.once('moveend', () => {
      setTimeout(() => {
        suppressUserZoomRef.current = false
      }, 0)
    })
  }

  // 위 zoomend 감지는 우리 자신의 flyTo/fitBounds 애니메이션이 진행되는 동안(약 0.8초) 억제되는데,
  // 만약 그 짧은 창 안에 사용자가 실제로 휠/핀치/더블클릭/줌 버튼으로 확대·축소하면 그 조작이
  // 감지되지 않고 누락되는 경합(race)이 있었습니다. 이런 제스처는 우리 코드가 절대 발생시키지
  // 않으므로, 억제 여부와 무관하게 항상 "사용자가 직접 조작했다"로 기록해 이 경합을 막습니다.
  useEffect(() => {
    const container = map.getContainer()
    const markUserZoomed = () => {
      userZoomedRef.current = true
    }
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) markUserZoomed() // 핀치 줌 제스처 시작
    }
    const onClick = (e: MouseEvent) => {
      const target = e.target
      if (target instanceof Element && target.closest('.leaflet-control-zoom-in, .leaflet-control-zoom-out')) {
        markUserZoomed()
      }
    }
    container.addEventListener('wheel', markUserZoomed, { passive: true })
    container.addEventListener('dblclick', markUserZoomed)
    container.addEventListener('touchstart', onTouchStart, { passive: true })
    // 줌 버튼(L.Control.Zoom)은 지도 클릭과 겹치지 않도록 자체적으로 클릭 버블링을 막으므로,
    // 버블 단계에서는 이 클릭을 받을 수 없습니다. capture 단계에서 먼저 가로챕니다.
    container.addEventListener('click', onClick, { capture: true })
    return () => {
      container.removeEventListener('wheel', markUserZoomed)
      container.removeEventListener('dblclick', markUserZoomed)
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('click', onClick, { capture: true })
    }
  }, [map])

  // 표시 중인 테마 전체가 보이도록 지도를 맞춤.
  // keepUserZoom: 테마를 고를 때는 사용자가 맞춰둔 축척을 존중하고, "전체 보기"를 직접 누른 경우에는
  // 무시하고 전체가 보이는 축척으로 되돌립니다.
  const fitToThemes = (keepUserZoom: boolean) => {
    if (themes.length === 0) return
    const pts = themes.flatMap((t) => t.locations.map((l) => l.coord))
    if (pts.length === 0) return // 위치가 없는 테마만 표시된 경우 fitBounds가 예외를 던지므로 방어
    const bounds = L.latLngBounds(pts)
    // 지점들이 서로 아주 가까우면(핵심지명·성지순례처럼 1~4곳뿐인 경우) fitBounds가 최대 줌까지
    // 확대해 버려 주변 지도를 함께 보기 어려우므로, 적당한 고정 줌으로 이동합니다.
    // 단, 사용자가 이미 직접 확대/축소를 조작한 적이 있다면 그 축척을 그대로 유지합니다.
    const span = Math.max(bounds.getNorth() - bounds.getSouth(), bounds.getEast() - bounds.getWest())
    suppressUserZoomRef.current = true
    if (span < 0.6) {
      const targetZoom = keepUserZoom && userZoomedRef.current ? map.getZoom() : 13
      map.flyTo(bounds.getCenter(), targetZoom, { duration: 0.8 })
    } else {
      map.fitBounds(bounds, { padding: [60, 60], maxZoom: 8 })
    }
    releaseSuppressionAfterMove()
  }

  // 표시 테마 집합이 바뀌거나 테마를 다시 고르면 전체가 보이도록 맞춤
  useEffect(() => {
    fitToThemes(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundsKey, themeRequest, map])

  // "전체 보기" 버튼: 지점을 골라 확대했거나 재생으로 이동한 뒤에도 전체 경로가 다시 보이도록 맞춤
  useEffect(() => {
    if (fitRequest > 0) fitToThemes(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest])

  // 지점 선택 시 이동
  useEffect(() => {
    if (!active || !selectedLocId) return
    const loc = active.locations.find((l) => l.id === selectedLocId)
    if (!loc) return
    // 지점 선택에 따른 자동 확대를 "사용자가 직접 확대/축소함"으로 오인하지 않도록 억제
    suppressUserZoomRef.current = true
    map.flyTo(loc.coord, Math.max(map.getZoom(), 7), { duration: 0.8 })
    releaseSuppressionAfterMove()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLocId, locRequest, active, map])

  // 재생 카메라 추적
  // playPos 는 매 프레임(rAF)마다 갱신되므로, 여기서 또 애니메이션을 걸면
  // 이전 이동이 끝나기 전에 계속 새로 시작되어 화면이 흔들리게 됩니다.
  // 애니메이션 없이 즉시 이동시켜야 부드럽게 따라갑니다.
  useEffect(() => {
    if (!active || playPos === null) return
    const pos = positionAt(active.locations.map((l) => l.coord), playPos)
    map.panTo(pos, { animate: false })
  }, [playPos, active, map])

  return null
}

function ThemeLayer({
  theme,
  isActive,
  playPos,
  onSelectLoc,
  onSelectTheme,
}: {
  theme: BibleMapTheme
  isActive: boolean
  playPos: number | null
  onSelectLoc: (id: string) => void
  onSelectTheme: (id: string) => void
}) {
  const coords = theme.locations.map((l) => l.coord)
  const dim = !isActive
  const path = useMemo(
    () => (isActive ? drawnPath(coords, playPos) : coords),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme.id, isActive, playPos],
  )
  const visibleCount = isActive && playPos !== null ? Math.floor(playPos) + 1 : theme.locations.length

  // 위치 이름 배지(.region-label) 크기를 줌 레벨에 맞춰 갱신. zoomend에서만 갱신해
  // 확대/축소 애니메이션 중 매 프레임 리렌더되지 않도록 합니다(전환 중 커지는 느낌은
  // Leaflet이 지도판 자체를 CSS로 확대/축소하는 기본 동작으로 이미 표현됩니다).
  const map = useMap()
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvent('zoomend', () => setZoom(map.getZoom()))

  // 재생(playPos)은 초당 수십 번 갱신되어 이 컴포넌트를 매 프레임 리렌더시킵니다.
  // 아이콘/클릭 핸들러를 매번 새로 만들면(재생 중이 아닌 테마까지 포함) Leaflet이 매 프레임
  // 마커 DOM을 다시 그리고 클릭 리스너를 재바인딩하게 되므로, playPos에 실제로 의존하지
  // 않는 값들은 따로 메모이즈해 재생 중에도 참조가 바뀌지 않도록 합니다.
  const baseIcons = useMemo(
    () =>
      theme.locations.map((loc, idx) =>
        theme.kind === 'region' ? labelIcon(loc.name, theme.color, dim, zoom) : pinIcon(idx + 1, theme.color, dim),
      ),
    [theme.id, theme.kind, theme.color, dim, zoom],
  )
  const eventHandlersList = useMemo(
    () =>
      theme.locations.map((loc) => ({
        click: () => {
          if (isActive) onSelectLoc(loc.id)
          else onSelectTheme(theme.id)
        },
      })),
    [theme.id, isActive, onSelectLoc, onSelectTheme],
  )

  return (
    <>
      {theme.kind === 'journey' && (
        <>
          <Polyline
            positions={path}
            pathOptions={{
              color: theme.color,
              weight: isActive ? 4 : 3,
              opacity: isActive ? 0.9 : 0.4,
              dashArray: '1 8',
              lineCap: 'round',
            }}
          />
          <Polyline
            positions={path}
            pathOptions={{ color: theme.color, weight: 2, opacity: isActive ? 0.45 : 0.2 }}
          />
        </>
      )}

      {theme.locations.map((loc, idx) => (
        <Marker
          key={`${theme.id}:${loc.id}`}
          position={loc.coord}
          icon={
            // 재생 중인 활성 여정만 핀을 순서대로 드러내는 애니메이션이 필요하므로 그 경우에만
            // 매 프레임 새로 계산하고, 그 외에는 메모이즈된 아이콘을 그대로 재사용합니다.
            isActive && theme.kind === 'journey' && playPos !== null
              ? pinIcon(idx + 1, theme.color, dim || idx >= visibleCount)
              : baseIcons[idx]
          }
          eventHandlers={eventHandlersList[idx]}
        >
          <Popup maxWidth={240}>
            <b>
              {theme.kind === 'journey' ? `${idx + 1}. ` : ''}
              {loc.name}
            </b>
            <br />
            <span style={{ opacity: 0.7 }}>
              {loc.nameEn} · {theme.title}
            </span>
            <br />
            {loc.desc}
          </Popup>
        </Marker>
      ))}

      {isActive && theme.kind === 'journey' && playPos !== null && (
        <Marker position={positionAt(coords, playPos)} icon={movingIcon} interactive={false} />
      )}
    </>
  )
}

// 지도 스타일(지도/위성) · 언어(한글/영어) 전환 컨트롤
function MapStyleSwitcher({
  styleKind,
  lang,
  onStyleChange,
  onLangChange,
}: {
  styleKind: MapStyleKind
  lang: MapLang
  onStyleChange: (s: MapStyleKind) => void
  onLangChange: (l: MapLang) => void
}) {
  if (!hasMapTiler) return null
  return (
    <div className="map-switcher" role="group" aria-label="지도 표시 설정">
      <div className="switcher-row">
        <button
          className={styleKind === 'map' ? 'on' : ''}
          onClick={() => onStyleChange('map')}
          aria-pressed={styleKind === 'map'}
        >
          🗺️ 지도
        </button>
        <button
          className={styleKind === 'satellite' ? 'on' : ''}
          onClick={() => onStyleChange('satellite')}
          aria-pressed={styleKind === 'satellite'}
        >
          🛰️ 위성
        </button>
      </div>
      <div className="switcher-row">
        <button className={lang === 'ko' ? 'on' : ''} onClick={() => onLangChange('ko')} aria-pressed={lang === 'ko'}>
          한글
        </button>
        <button className={lang === 'en' ? 'on' : ''} onClick={() => onLangChange('en')} aria-pressed={lang === 'en'}>
          English
        </button>
      </div>
    </div>
  )
}

export default function MapView(props: Props) {
  const { themes, activeId, onSelectLoc, onSelectTheme, playPos, selectedLocId, fitRequest, themeRequest, locRequest } = props
  const active = themes.find((t) => t.id === activeId) ?? null
  const [styleKind, setStyleKind] = useState<MapStyleKind>('map')
  const [lang, setLang] = useState<MapLang>('ko')
  // 배경 지도가 지명 표기를 직접 바꾼 스타일(East Sea 표기 포함)로 그려지고 있는지.
  // 그렇지 않은 경우(키 없음·스타일 변환 실패)에만 East Sea 덮어쓰기 라벨을 사용합니다.
  const [labelsLocalized, setLabelsLocalized] = useState(false)

  return (
    <div className="map-wrap">
      <MapContainer center={[33, 33]} zoom={5} scrollWheelZoom worldCopyJump zoomControl={false}>
        <ZoomControl position="bottomleft" />

        {hasMapTiler ? (
          <Suspense fallback={<div className="map-loading"><div className="box">지도를 불러오는 중…</div></div>}>
            <MapTilerLayer
              apiKey={MAPTILER_KEY!}
              style={STYLE_ID[styleKind]}
              lang={lang}
              onLocalizedChange={setLabelsLocalized}
            />
          </Suspense>
        ) : (
          // 안전망: 키가 설정되지 않은 개발 환경에서 지도가 완전히 빈 화면이 되지 않도록 함
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
        )}

        {!labelsLocalized && <SeaLabelOverlays lang={lang} />}

        {themes.map((theme) => (
          <ThemeLayer
            key={theme.id}
            theme={theme}
            isActive={theme.id === activeId}
            playPos={playPos}
            onSelectLoc={onSelectLoc}
            onSelectTheme={onSelectTheme}
          />
        ))}

        <MapController
          themes={themes}
          activeId={activeId}
          selectedLocId={selectedLocId}
          playPos={playPos}
          fitRequest={fitRequest}
          themeRequest={themeRequest}
          locRequest={locRequest}
        />
      </MapContainer>

      <MapStyleSwitcher styleKind={styleKind} lang={lang} onStyleChange={setStyleKind} onLangChange={setLang} />

      {!hasMapTiler && (
        <div className="key-missing-badge">MapTiler API 키가 설정되지 않아 기본 지도로 표시됩니다.</div>
      )}

      {active && (
        <div className="legend">
          <div className="lg-title">
            {active.icon} {active.title}
          </div>
          <div className="lg-row">{active.book}</div>
          <div className="lg-row">{active.era}</div>
          <div className="lg-row">
            {active.kind === 'journey' ? '번호 순서대로 이동' : '지역 분포'} · 지점 {active.locations.length}곳
          </div>
          {themes.length > 1 && (
            <div className="lg-row" style={{ marginTop: 6, opacity: 0.9 }}>
              비교 중: {themes.length}개 테마
            </div>
          )}
        </div>
      )}

      {themes.length === 0 && (
        <div className="empty-hint">
          <div className="box">왼쪽 메뉴에서 성경 지도 테마를 선택하세요.</div>
        </div>
      )}
    </div>
  )
}
