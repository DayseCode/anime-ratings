import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { configured, supabase } from './supabase.js'
import { KINDS, SONG_COLUMNS, applyScoreChanges, applySongEvent, compareText, fetchAllSongs, hasLink, normalizeSong, pickSource, stats } from './utils.js'
import SongTable from './components/SongTable.jsx'
import AuthModal from './components/AuthModal.jsx'
import { AddSongModal, UsersModal } from './components/AdminModal.jsx'
import EditSongModal from './components/EditSongModal.jsx'
import OnlineButton from './components/OnlineButton.jsx'
import LogsPage from './components/LogsPage.jsx'
import Player from './components/Player.jsx'
import ColumnsMenu from './components/ColumnsMenu.jsx'
import AccountMenu from './components/AccountMenu.jsx'
import ThemeToggle from './components/ThemeToggle.jsx'
import StatsPage from './components/StatsPage.jsx'
import TasteMatch from './components/TasteMatch.jsx'
import './features.css'
import { applySkin, isSkin } from './skins.js'

const PAGE = 200
const DEFAULT_SORT = { key: 'title', dir: 'asc' } // A-Z by name, "OP2" before "OP10"
const ECHO_MS = 10000 // how long to wait for the realtime echo of my own edit

const asVideoSource = (v) => (v === 'v' || v === 'a' ? v : 'yt')
const isOn = (v) => v === true

/* A setting saved in the account (so it works on every device): shown at once, undone if saving fails. */
function useAccountPref(session, key, parse, notify) {
  const saved = parse(session?.user?.user_metadata?.[key])
  const [value, setValue] = useState(saved)
  useEffect(() => setValue(saved), [saved])
  const ref = useRef(value)
  ref.current = value
  const change = useCallback(
    async (next) => {
      const before = ref.current
      setValue(next)
      const { error } = await supabase.auth.updateUser({ data: { [key]: next } })
      if (error) {
        setValue(before)
        notify(`Not saved: ${error.message}`)
      }
    },
    [key, notify]
  )
  return [value, change]
}

export default function App() {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [raters, setRaters] = useState([])
  const [data, setData] = useState({ OP: [], ED: [], INSERT: [] })
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState('songs') // 'songs' | 'stats' | 'logs'
  const [tab, setTab] = useState('OP')
  const [search, setSearch] = useState('')
  const [onlyUnrated, setOnlyUnrated] = useState(false)
  const [sort, setSort] = useState(DEFAULT_SORT) // user-side only, never saved
  const [showAll, setShowAll] = useState(false)
  const [showAuth, setShowAuth] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [showUsers, setShowUsers] = useState(false)
  const [editing, setEditing] = useState(null)
  const [showTaste, setShowTaste] = useState(false)
  const [track, setTrack] = useState(null) // what the player is playing
  const [online, setOnline] = useState([])
  const [toast, setToast] = useState(null)
  const toastTimer = useRef()

  /* ---------- theme (dark / light), remembered in this browser ---------- */
  const [theme, setTheme] = useState(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'))
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('theme', theme) } catch { /* ignore */ }
  }, [theme])
  const toggleTheme = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), [])

  /* ---------- colour theme / skin (Sakura, Neon Party, ...): remembered here and saved in the account ---------- */
  const [skin, setSkin] = useState(() => document.documentElement.dataset.skin || 'sakura')
  const metaSkin = session?.user?.user_metadata?.skin
  useEffect(() => {
    // after login, the skin saved in the account wins (so it follows you to every device)
    if (isSkin(metaSkin)) {
      setSkin(metaSkin)
      applySkin(metaSkin)
      try { localStorage.setItem('skin', metaSkin) } catch { /* ignore */ }
    }
  }, [metaSkin])
  const skinRef = useRef(skin)
  skinRef.current = skin
  const changeSkin = useCallback(
    async (id) => {
      if (!isSkin(id) || id === skinRef.current) return
      setSkin(id)
      applySkin(id)
      try { localStorage.setItem('skin', id) } catch { /* ignore */ }
      const { error } = await supabase.auth.updateUser({ data: { skin: id } })
      if (error) notify(`Saved on this device only: ${error.message}`)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  const headRef = useRef(null)
  const recentLocal = useRef(new Map()) // my own recent edits per cell: [{ value, t }] (to ignore their echo)
  const pendingLive = useRef([]) // score changes from other people, applied once per second
  const liveTimer = useRef(null)

  const notify = useCallback((text, type = 'error') => {
    setToast({ text, type })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 4000)
  }, [])

  /* ---------- layout helpers: sticky header height + visible width ---------- */
  useEffect(() => {
    const root = document.documentElement
    const setVw = () => root.style.setProperty('--vw', `${root.clientWidth}px`)
    setVw()
    window.addEventListener('resize', setVw)
    const ro = new ResizeObserver(setVw)
    ro.observe(root)
    let ro2
    if (headRef.current) {
      const setH = () => root.style.setProperty('--head-h', `${headRef.current.offsetHeight}px`)
      setH()
      ro2 = new ResizeObserver(setH)
      ro2.observe(headRef.current)
    }
    return () => {
      window.removeEventListener('resize', setVw)
      ro.disconnect()
      ro2?.disconnect()
    }
  }, [])

  /* ---------- auth ---------- */
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  const userId = session?.user?.id ?? null

  useEffect(() => {
    setProfile(null) // never keep the previous account's rights
    if (!userId) return
    let stale = false
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle().then(({ data }) => { if (!stale) setProfile(data) })
    return () => { stale = true }
  }, [userId])

  const isAdmin = Boolean(profile?.is_admin)

  /* ---------- load data ---------- */
  const reloadRaters = useCallback(async () => {
    const { data, error } = await supabase.from('raters').select('*').order('position').order('id')
    if (error) notify(error.message)
    else setRaters(data)
  }, [notify])

  const reloadKind = useCallback(async (kind) => {
    try {
      const songs = await fetchAllSongs(supabase, kind)
      setData((d) => ({ ...d, [kind]: songs }))
    } catch (e) {
      notify(e.message)
    }
  }, [notify])

  useEffect(() => {
    if (!configured) return setLoading(false)
    Promise.all([reloadRaters(), ...KINDS.map((k) => reloadKind(k.key))]).then(() => setLoading(false))
  }, [reloadRaters, reloadKind])

  /* ---------- live scores from other people (Supabase Realtime) ---------- */
  useEffect(() => {
    if (!configured) return
    const flush = () => {
      liveTimer.current = null
      const batch = pendingLive.current
      pendingLive.current = []
      if (batch.length) setData((d) => applyScoreChanges(d, batch))
    }
    const ch = supabase
      .channel('scores-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'scores' }, (p) => {
        const row = p.eventType === 'DELETE' ? p.old : p.new
        if (!row || row.song_id == null || row.rater_id == null) return
        const value = p.eventType === 'DELETE' ? null : Number(row.score)
        // echo of my own edit: every recent value counts, so 5 -> 7 in quick succession does not flip back to 5
        const cell = `${row.song_id}:${row.rater_id}`
        const mine = (recentLocal.current.get(cell) ?? []).filter((e) => Date.now() - e.t < ECHO_MS)
        const echo = mine.findIndex((e) => e.value === value)
        if (echo !== -1) mine.splice(echo, 1)
        if (mine.length) recentLocal.current.set(cell, mine)
        else recentLocal.current.delete(cell)
        if (echo !== -1) return
        pendingLive.current.push({ songId: row.song_id, raterId: row.rater_id, value })
        if (!liveTimer.current) liveTimer.current = setTimeout(flush, 1000) // batch: at most 1 update / second
      })
      // songs added / edited / deleted by an admin
      .on('postgres_changes', { event: '*', schema: 'public', table: 'songs' }, (p) => {
        setData((d) => applySongEvent(d, p))
        if (p.eventType === 'DELETE') setTrack((t) => (t && t.song.id === p.old?.id ? null : t))
      })
      .subscribe()

    // phones put the connection to sleep in the background: catch up when the tab comes back
    let hiddenAt = 0
    const onVisible = () => {
      if (document.hidden) hiddenAt = Date.now()
      else if (hiddenAt && Date.now() - hiddenAt > 30000) KINDS.forEach((k) => reloadKind(k.key))
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(liveTimer.current)
      liveTimer.current = null
      supabase.removeChannel(ch)
    }
  }, [reloadKind])

  const myRater = useMemo(() => (userId ? raters.find((r) => r.user_id === userId) ?? null : null), [raters, userId])
  const myRaterId = myRater?.id ?? null

  /* ---------- who is online (Supabase Realtime presence) ---------- */
  const presenceName = myRater?.name || profile?.username || session?.user?.email?.split('@')[0] || null
  const guestKey = useRef(null)
  if (!guestKey.current) guestKey.current = crypto.randomUUID ? crypto.randomUUID() : String(Math.random())
  const chRef = useRef(null)
  const readyRef = useRef(false)
  const nameRef = useRef(null)
  nameRef.current = presenceName

  useEffect(() => {
    if (!configured) return
    const key = userId ?? guestKey.current
    const ch = supabase.channel('online-users', { config: { presence: { key } } })
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState()
      setOnline(Object.entries(st).map(([k, metas]) => ({ key: k, ...(metas[metas.length - 1] || {}) })))
    })
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        readyRef.current = true
        ch.track({ name: nameRef.current, user: Boolean(userId) })
      }
    })
    chRef.current = ch
    return () => {
      readyRef.current = false
      chRef.current = null
      supabase.removeChannel(ch)
    }
  }, [userId])

  useEffect(() => {
    if (readyRef.current) chRef.current?.track({ name: presenceName, user: Boolean(userId) })
  }, [presenceName, userId])

  /* ---------- actions ---------- */
  const saveScore = useCallback(
    async (songId, raterId, value, kind = tab) => {
      // guests and users without their own column can never write anything
      if (!userId || (!isAdmin && raterId !== myRaterId)) return
      const cell = `${songId}:${raterId}`
      recentLocal.current.set(cell, [...(recentLocal.current.get(cell) ?? []), { value: value ?? null, t: Date.now() }])
      pendingLive.current = pendingLive.current.filter((c) => c.songId !== songId || c.raterId !== raterId) // my edit is newer
      setData((d) => ({
        ...d,
        [kind]: d[kind].map((s) => {
          if (s.id !== songId) return s
          const scores = { ...s.scores }
          if (value == null) delete scores[raterId]
          else scores[raterId] = value
          return { ...s, scores, ...stats(scores) }
        }),
      }))
      const { error } =
        value == null
          ? await supabase.from('scores').delete().eq('song_id', songId).eq('rater_id', raterId)
          : await supabase
              .from('scores')
              .upsert({ song_id: songId, rater_id: raterId, score: value, updated_at: new Date().toISOString() }, { onConflict: 'song_id,rater_id' })
      if (error) {
        notify(`Not saved: ${error.message}`)
        reloadKind(kind)
      }
    },
    [tab, notify, reloadKind, userId, isAdmin, myRaterId]
  )

  // returns true when the song was deleted
  const deleteSong = useCallback(
    async (song) => {
      if (!confirm(`Delete "${song.title}${song.song ? ' – ' + song.song : ''}" and all its scores?`)) return false
      const { error } = await supabase.from('songs').delete().eq('id', song.id)
      if (error) {
        notify(error.message)
        return false
      }
      setData((d) => ({ ...d, [song.kind]: d[song.kind].filter((s) => s.id !== song.id) }))
      setTrack((t) => (t && t.song.id === song.id ? null : t))
      notify('Deleted', 'ok')
      return true
    },
    [notify]
  )

  const addSong = useCallback(async (row) => {
    const { data: created, error } = await supabase.from('songs').insert(row).select(SONG_COLUMNS).single()
    if (error) return error.message
    // the realtime event may have added it already
    setData((d) => (d[row.kind].some((s) => s.id === created.id) ? d : { ...d, [row.kind]: [...d[row.kind], normalizeSong(created)] }))
    return null
  }, [])

  // returns an error message or null
  const updateSong = useCallback(async (id, patch) => {
    const { data: u, error } = await supabase.from('songs').update(patch).eq('id', id).select(SONG_COLUMNS).single()
    if (error) return error.message
    setData((d) => ({ ...d, [u.kind]: d[u.kind].map((s) => (s.id === id ? { ...s, ...u } : s)) }))
    return null
  }, [])

  /* ---------- column visibility / order (saved in this browser only) ---------- */
  const [colCfg, setColCfg] = useState(() => {
    try {
      const c = JSON.parse(localStorage.getItem('table.columns.v1'))
      return { order: c?.order ?? [], hidden: c?.hidden ?? [] }
    } catch {
      return { order: [], hidden: [] }
    }
  })
  useEffect(() => {
    try { localStorage.setItem('table.columns.v1', JSON.stringify(colCfg)) } catch { /* ignore */ }
  }, [colCfg])

  const raterById = useMemo(() => Object.fromEntries(raters.map((r) => [r.id, r])), [raters])
  const orderedKeys = useMemo(() => {
    const master = ['author', 'song', 'avg', ...raters.map((r) => `r:${r.id}`)]
    const valid = new Set(master)
    const saved = colCfg.order.filter((k) => valid.has(k))
    return [...saved, ...master.filter((k) => !saved.includes(k))]
  }, [raters, colCfg.order])
  const hiddenSet = useMemo(() => new Set(colCfg.hidden), [colCfg.hidden])
  const menuItems = useMemo(
    () =>
      orderedKeys
        .filter((k) => tab === 'INSERT' || (k !== 'author' && k !== 'song'))
        .map((k) => ({
          key: k,
          label: k === 'author' ? 'Author' : k === 'song' ? 'Song' : k === 'avg' ? 'Avg' : raterById[k.slice(2)]?.name ?? k,
          mine: myRaterId != null && k === `r:${myRaterId}`,
        })),
    [orderedKeys, tab, raterById, myRaterId]
  )
  const columns = useMemo(() => menuItems.filter((i) => !hiddenSet.has(i.key)).map((i) => i.key), [menuItems, hiddenSet])

  const toggleColumn = useCallback((key) => {
    setColCfg((c) => ({ ...c, hidden: c.hidden.includes(key) ? c.hidden.filter((k) => k !== key) : [...c.hidden, key] }))
  }, [])
  const moveColumn = useCallback(
    (from, over) => {
      setColCfg((c) => {
        const arr = [...orderedKeys]
        const a = arr.indexOf(from)
        const b = arr.indexOf(over)
        if (a < 0 || b < 0) return c
        arr.splice(a, 1)
        arr.splice(b, 0, from)
        return { ...c, order: arr }
      })
    },
    [orderedKeys]
  )
  const resetColumns = useCallback(() => setColCfg({ order: [], hidden: [] }), [])
  const showAllColumns = useCallback(() => setColCfg((c) => ({ ...c, hidden: [] })), [])
  // hide every other person's column (Avg / Author / Song keep whatever state they have)
  const onlyMyColumn = useCallback(
    () =>
      setColCfg((c) => ({
        ...c,
        hidden: [...c.hidden.filter((k) => !k.startsWith('r:')), ...raters.filter((r) => r.id !== myRaterId).map((r) => `r:${r.id}`)],
      })),
    [raters, myRaterId]
  )

  /* ---------- sort (local to this browser) ---------- */
  const onSort = (key) => {
    if (!sortAllowed(key)) return
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: ['title', 'author', 'song'].includes(key) ? 'asc' : 'desc' }))
  }
  const openTab = (kind) => {
    // only Inserts have Author / Song columns
    if (kind !== 'INSERT' && (sort.key === 'author' || sort.key === 'song')) setSort(DEFAULT_SORT)
    setTab(kind)
    setView('songs')
  }

  const rows = useMemo(() => {
    let list = data[tab]
    const q = search.trim().toLowerCase()
    if (q) list = list.filter((s) => [s.title, s.author, s.song].some((x) => (x || '').toLowerCase().includes(q)))
    if (onlyUnrated && myRaterId) list = list.filter((s) => s.scores[myRaterId] == null)
    const mul = sort.dir === 'asc' ? 1 : -1
    const isText = sort.key === 'title' || sort.key === 'author' || sort.key === 'song'
    const val = (s) => (sort.key === 'avg' ? s.avg : s.scores[sort.key.slice(2)] ?? null)
    return [...list].sort((a, b) => {
      if (isText) {
        const t1 = a[sort.key] ?? '', t2 = b[sort.key] ?? ''
        if (!t1 && t2) return 1 // empty values always last
        if (t1 && !t2) return -1
        return (compareText(t1, t2) || compareText(a.song, b.song) || a.id - b.id) * mul
      }
      const x = val(a), y = val(b)
      if (x == null && y == null) return 0
      if (x == null) return 1
      if (y == null) return -1
      return (x - y) * mul
    })
  }, [data, tab, search, onlyUnrated, myRaterId, sort])

  useEffect(() => setShowAll(false), [tab, search, onlyUnrated, sort])

  /* ---------- preferences saved in the account ---------- */
  const [videoPref, changeVideoSource] = useAccountPref(session, 'video_source', asVideoSource, notify)
  const prefRef = useRef(videoPref)
  prefRef.current = videoPref
  const [hideAvg, changeHideAvg] = useAccountPref(session, 'hide_avg', isOn, notify) // hide the average in the full-screen player
  const [autoNext, changeAutoNext] = useAccountPref(session, 'autoplay_next', isOn, notify) // auto-play the next song when one ends
  const [blind, changeBlind] = useAccountPref(session, 'blind_mode', isOn, notify) // hide others' scores / the average until I rate a song
  const blindOn = blind && myRaterId != null

  // while blind mode is on, sorting by Avg or by someone else's column would leak the scores
  const sortAllowed = useCallback((key) => !blindOn || !(key === 'avg' || (key.startsWith('r:') && key !== `r:${myRaterId}`)), [blindOn, myRaterId])
  useEffect(() => {
    if (!sortAllowed(sort.key)) setSort(DEFAULT_SORT)
  }, [sortAllowed, sort.key])

  /* ---------- player ---------- */
  const playlist = useMemo(() => rows.filter(hasLink), [rows])
  const playlistRef = useRef(playlist)
  playlistRef.current = playlist
  // where the playing song was last seen in the list: with "Only songs I haven't rated" on, a song
  // leaves the list as soon as it is rated, and "next" must go on from there, not from the top
  const lastPos = useRef({ id: null, i: 0 })
  useEffect(() => { lastPos.current = { id: null, i: 0 } }, [tab, search, onlyUnrated, sort])
  useEffect(() => {
    const i = track ? playlist.findIndex((s) => s.id === track.song.id) : -1
    if (i !== -1) lastPos.current = { id: track.song.id, i }
  }, [playlist, track])
  // index of the first song after the given one
  const indexAfter = useCallback((id) => {
    const i = playlistRef.current.findIndex((s) => s.id === id)
    if (i !== -1) return i + 1
    return lastPos.current.id === id ? lastPos.current.i : 0
  }, [])

  const playSong = useCallback((song) => {
    setTrack({ song, src: pickSource(song, prefRef.current) })
  }, [])

  // listen to a song from the AnimeThemes import before it is added (null = stop); it has no rating and no next/prev
  const previewSong = useCallback((p) => {
    if (!p) return setTrack((t) => (t?.song.preview ? null : t))
    const song = { id: 'preview', preview: true, kind: p.kind, title: p.title, author: null, song: null, youtube_url: null, vlink_url: p.vlink_url, scores: {}, avg: null, n: 0 }
    setTrack({ song, src: 'v' })
  }, [])

  const step = useCallback((dir) => {
    setTrack((t) => {
      if (!t || t.song.preview) return t
      const list = playlistRef.current
      const after = indexAfter(t.song.id)
      const inList = list[after - 1]?.id === t.song.id
      const before = inList ? after - 2 : (after || list.length) - 1
      const next = list[dir > 0 ? after : before]
      return next ? { song: next, src: pickSource(next, prefRef.current) } : t
    })
  }, [indexAfter])
  const next = useCallback(() => step(1), [step])
  const prev = useCallback(() => step(-1), [step])
  const trackRef = useRef(null)
  trackRef.current = track
  const liveSong = useMemo(() => {
    if (!track) return null
    for (const k of Object.keys(data)) {
      const s = data[k].find((x) => x.id === track.song.id)
      if (s) return s
    }
    return track.song
  }, [data, track])

  // score the song that is playing, in my own column (null = remove my score)
  const rateCurrent = useCallback(
    (value) => {
      const t = trackRef.current
      if (t && myRaterId != null) saveScore(t.song.id, myRaterId, value, t.song.kind)
    },
    [saveScore, myRaterId]
  )

  // jump to the next song (in the list you are looking at) that I have not rated; returns false if none
  const nextUnrated = useCallback(() => {
    const list = playlistRef.current
    const cur = trackRef.current?.song.id
    const from = indexAfter(cur)
    const s = [...list.slice(from), ...list.slice(0, from)].find((x) => x.id !== cur && x.scores[myRaterId] == null)
    if (!s) return false
    playSong(s)
    return true
  }, [myRaterId, indexAfter, playSong])

  // random song from the current list that I have not rated; returns false if none
  const shuffle = useCallback(() => {
    const cur = trackRef.current?.song.id
    const pool = playlistRef.current.filter((s) => s.id !== cur && s.scores[myRaterId] == null)
    if (!pool.length) return false
    playSong(pool[Math.floor(Math.random() * pool.length)])
    return true
  }, [myRaterId, playSong])
  const setSource = useCallback((src) => setTrack((t) => (t ? { ...t, src } : t)), [])
  const closePlayer = useCallback(() => setTrack(null), [])

  /* ---------- render ---------- */
  if (!configured) {
    return (
      <div className="center-msg">
        <h2>Supabase is not configured</h2>
        <p>Create <code>.env.local</code> with <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> (locally),
        or add them as Environment Variables in Vercel, then restart / redeploy.</p>
      </div>
    )
  }

  const onLogs = view === 'logs' && isAdmin
  const onStats = view === 'stats'
  const onSongs = !onLogs && !onStats
  const visible = showAll ? rows : rows.slice(0, PAGE)

  return (
    <div className="app">
      <div className="sticky-head" ref={headRef}>
        <header className="topbar">
          <nav className="tabs">
            {KINDS.map((k) => (
              <button key={k.key} className={onSongs && tab === k.key ? 'on' : ''} onClick={() => openTab(k.key)}>
                {k.label} <span className="count">{data[k.key].length}</span>
              </button>
            ))}
            <button className={onStats ? 'on' : ''} onClick={() => setView('stats')}>Stats</button>
            {isAdmin && (
              <button className={onLogs ? 'on' : ''} onClick={() => setView('logs')}>Logs</button>
            )}
          </nav>
          <div className="user-area">
            <OnlineButton online={online} myKey={userId ?? guestKey.current} />
            <ThemeToggle theme={theme} onToggle={toggleTheme} />
            <AccountMenu
              session={session}
              name={profile?.username}
              email={session?.user?.email}
              columnName={myRater?.name}
              isAdmin={isAdmin}
              videoSource={videoPref}
              autoNext={autoNext}
              onAutoNext={changeAutoNext}
              skin={skin}
              onSkin={changeSkin}
              onVideoSource={changeVideoSource}
              blind={blind}
              blindAvailable={myRaterId != null}
              onBlind={changeBlind}
              onTaste={() => setShowTaste(true)}
              onUsers={() => setShowUsers(true)}
              onLogin={() => setShowAuth(true)}
              onLogout={() => supabase.auth.signOut()}
            />
          </div>
        </header>

        {onSongs && session && profile && !myRater && !isAdmin && (
          <div className="banner">
            Your account isn’t linked to a rating column yet. Ask an admin to link you — then you can click your own column to add scores.
          </div>
        )}
        {onSongs && !session && <div className="banner soft">Log in to add your own scores. Click any column header to sort (only for you).</div>}

        {onSongs && (
          <div className="toolbar">
            <input className="search" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
            {myRaterId && (
              <label className="check">
                <input type="checkbox" checked={onlyUnrated} onChange={(e) => setOnlyUnrated(e.target.checked)} />
                <span className="long">Only songs I haven’t rated</span>
                <span className="short">Unrated</span>
              </label>
            )}
            {(sort.key !== DEFAULT_SORT.key || sort.dir !== DEFAULT_SORT.dir) && (
              <button className="btn small" onClick={() => setSort(DEFAULT_SORT)}>Reset sort</button>
            )}
            <span className="muted">{rows.length} shown</span>
            <div className="toolbar-right">
              {isAdmin && (
                <button className="btn" onClick={() => setShowAdd(true)} title="Add song" aria-label="Add song">+<span className="lbl"> Add song</span></button>
              )}
              <ColumnsMenu
                items={menuItems}
                hidden={hiddenSet}
                onToggle={toggleColumn}
                onMove={moveColumn}
                onReset={resetColumns}
                onShowAll={showAllColumns}
                onOnlyMine={myRaterId ? onlyMyColumn : undefined}
              />
            </div>
          </div>
        )}
      </div>

      <div className="table-scroll">
      {onLogs ? (
        <LogsPage />
      ) : loading ? (
        <div className="center-msg vw">Loading…</div>
      ) : onStats ? (
        <StatsPage data={data} raters={raters} myRaterId={myRaterId} onPlay={playSong} />
      ) : (
        <>
          <SongTable
            songs={visible}
            kind={tab}
            columns={columns}
            raterById={raterById}
            myRaterId={myRaterId}
            isAdmin={isAdmin}
            playingId={track?.song.id}
            sort={sort}
            blind={blindOn}
            onSort={onSort}
            onSave={saveScore}
            onEdit={setEditing}
            onPlay={playSong}
          />
          {!showAll && rows.length > PAGE && (
            <div className="more vw">
              <button className="btn" onClick={() => setShowAll(true)}>Show all {rows.length}</button>
            </div>
          )}
        </>
      )}
      </div>

      {track && (
        <Player
          track={track}
          liveSong={liveSong}
          autoNext={autoNext}
          rating={{
            raterId: track.song.preview ? null : myRaterId,
            column: myRater?.name,
            hint: track.song.preview ? 'Preview of a song that has not been added yet.' : session ? 'Ask an admin to link your account to a rating column to rate songs.' : 'Log in to rate songs.',
            hideAvg,
            onToggleAvg: () => changeHideAvg(!hideAvg),
            onRate: rateCurrent,
            onNextUnrated: nextUnrated,
            onShuffle: shuffle,
            blind: blindOn,
          }}
          onClose={closePlayer}
          onNext={next}
          onPrev={prev}
          onSource={setSource}
        />
      )}

      {showTaste && (
        <TasteMatch
          data={data}
          raters={raters}
          myRaterId={myRaterId}
          onPlay={(s) => { setShowTaste(false); playSong(s) }}
          onClose={() => setShowTaste(false)}
        />
      )}
      {showAuth && <AuthModal onClose={() => setShowAuth(false)} />}
      {showUsers && isAdmin && (
        <UsersModal raters={raters} reloadRaters={reloadRaters} currentUserId={userId} onClose={() => setShowUsers(false)} />
      )}
      {showAdd && isAdmin && (
        <AddSongModal
          data={data}
          onAdd={addSong}
          onEdit={setEditing}
          onPreview={previewSong}
          previewUrl={track?.song.preview ? track.song.vlink_url : null}
          onClose={() => { setShowAdd(false); previewSong(null) }}
        />
      )}
      {editing && isAdmin && (
        <EditSongModal song={editing} onSave={updateSong} onDelete={deleteSong} onClose={() => setEditing(null)} />
      )}
      {toast && <div className={`toast ${toast.type}`}>{toast.text}</div>}
    </div>
  )
}
