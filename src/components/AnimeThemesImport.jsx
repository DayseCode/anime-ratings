import { useMemo, useRef, useState } from 'react'

/* Import OP / ED rows from the AnimeThemes database (https://animethemes.moe).
   Type an anime title -> pick the anime -> tick the themes -> they are added as normal rows,
   with the AnimeThemes video link in the VLINK column. Works only in the browser, no DB changes. */
// GraphQL API (the old REST one at api.animethemes.moe was shut down). Docs: https://api-docs.animethemes.moe/graphql/
const API_URL = 'https://graphql.animethemes.moe/'
const QUERY = `query ($q: String!) {
  search(search: $q, first: 10) {
    anime {
      data {
        id
        year
        title { romaji }
        themes {
          id
          type
          sequence
          slug
          song { title { romaji } staff { role artist { name { main } } } }
          entries { version notes videos { nodes { link nc resolution source lyrics subbed overlap } } }
        }
      }
    }
  }
}`
const OVERLAP = { TRANS: 'transition into episode', OVER: 'over episode' } // NONE = the video is clean

async function searchAnime(q) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { q } }),
  })
  if (res.status === 429) throw new Error('too many requests, wait a minute')
  if (!res.ok) throw new Error(`AnimeThemes answered ${res.status}`)
  const { data, errors } = await res.json()
  if (errors?.length) throw new Error(errors[0].message) // GraphQL reports errors with status 200
  const a = data.search.anime
  return Array.isArray(a) ? a : a.data ?? a.nodes ?? [] // the API has changed this shape more than once
}

const norm = (s) => String(s || '').trim().toLowerCase()

// every video of a theme as { url, label }, best choice first (lowest version, no-credits, no episode overlap, highest resolution)
function videoOptions(theme) {
  const seen = new Set()
  const list = []
  for (const entry of theme.entries) {
    for (const v of entry.videos.nodes) {
      if (seen.has(v.link)) continue
      seen.add(v.link)
      const overlap = OVERLAP[v.overlap]
      const parts = [`v${entry.version}`]
      if (v.nc) parts.push('no credits')
      if (v.resolution) parts.push(`${v.resolution}p`)
      if (v.source) parts.push(v.source)
      if (v.lyrics) parts.push('lyrics')
      if (v.subbed) parts.push('subbed')
      if (overlap) parts.push(overlap)
      if (entry.notes) parts.push(entry.notes)
      list.push({ url: v.link, label: parts.join(' · '), rank: [entry.version, v.nc ? 0 : 1, overlap ? 1 : 0, v.lyrics || v.subbed ? 1 : 0, -(v.resolution ?? 0)] })
    }
  }
  return list.sort((a, b) => {
    for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i]
    return 0
  })
}

function themesOf(anime) {
  return anime.themes
    .filter((t) => t.type === 'OP' || t.type === 'ED')
    .map((t) => ({
      key: t.id,
      kind: t.type,
      slug: t.sequence == null ? t.slug.replace(/^(OP|ED)1/, '$1') : t.slug, // the only OP is called [OP] in our table, not [OP1]
      seq: t.sequence ?? 0,
      song: t.song?.title.romaji || '',
      artists: [...new Set((t.song?.staff ?? []).filter((p) => p.role === 'Performance').map((p) => p.artist.name.main))].join(', '), // a group is listed once per member
      options: videoOptions(t),
    }))
    .sort((a, b) => (a.kind === b.kind ? a.seq - b.seq : a.kind === 'OP' ? -1 : 1))
}

export default function AnimeThemesImport({ data, onAdd, onPreview, previewUrl }) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [found, setFound] = useState(null) // null = not searched yet
  const [searched, setSearched] = useState('') // the text `found` belongs to
  const [current, setCurrent] = useState(null) // the anime whose themes are shown
  const [rows, setRows] = useState([]) // [{ ...theme, title, opt, checked }]
  const [msg, setMsg] = useState(null)
  const reqId = useRef(0)

  // preview goes to the app's built-in player (see previewSong in App.jsx)
  const playing = (r) => previewUrl != null && previewUrl === r.options[r.opt]?.url
  const toggle = (r) => (playing(r) ? onPreview(null) : onPreview({ kind: r.kind, title: r.title, vlink_url: r.options[r.opt].url }))

  const open = (anime) => {
    setCurrent(anime)
    setMsg(null)
    setRows(
      themesOf(anime).map((t) => ({ ...t, title: `${anime.title.romaji} [${t.slug}]`, opt: 0, checked: t.options.length > 0 }))
    )
  }

  async function search(e) {
    e.preventDefault()
    const text = q.trim()
    if (!text) return
    const id = ++reqId.current
    setBusy(true)
    setMsg(null)
    setCurrent(null)
    setRows([])
    try {
      const list = await searchAnime(text)
      if (id !== reqId.current) return
      setFound(list)
      setSearched(text)
      if (list.length === 1) open(list[0])
    } catch (err) {
      if (id !== reqId.current) return
      setFound(null)
      setMsg({ type: 'error', text: `Could not load AnimeThemes (${err.message}). Check your connection and try again.` })
    } finally {
      if (id === reqId.current) setBusy(false)
    }
  }

  // already in the table: same title in the same tab, or the same video link anywhere
  const existing = useMemo(() => {
    const titles = new Set()
    const links = new Set()
    for (const k of ['OP', 'ED']) {
      for (const s of data[k] || []) {
        titles.add(`${k}|${norm(s.title)}`)
        if (s.vlink_url) links.add(norm(s.vlink_url))
      }
    }
    return { titles, links }
  }, [data])
  const isDup = (r) => existing.titles.has(`${r.kind}|${norm(r.title)}`) || (r.options[r.opt] && existing.links.has(norm(r.options[r.opt].url)))

  const patch = (key, p) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const chosen = rows.filter((r) => r.checked && r.options.length && !isDup(r) && r.title.trim())

  async function addSelected() {
    setAdding(true)
    setMsg(null)
    let ok = 0
    let failed = null
    for (const r of chosen) {
      const err = await onAdd({ kind: r.kind, title: r.title.trim(), youtube_url: null, vlink_url: r.options[r.opt].url })
      if (err) { failed = err; break }
      ok += 1
      patch(r.key, { checked: false })
    }
    setAdding(false)
    setMsg(failed ? { type: 'error', text: `Added ${ok}, then stopped: ${failed}` } : { type: 'ok', text: `Added ${ok} song${ok === 1 ? '' : 's'}.` })
  }

  const setAll = (v) => setRows((rs) => rs.map((r) => ({ ...r, checked: v && r.options.length > 0 })))

  return (
    <details className="at-import">
      <summary>Import from AnimeThemes</summary>
      <form className="at-search" onSubmit={search}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Anime title, e.g. Bleach" aria-label="Anime title" />
        <button className="btn primary" disabled={busy || !q.trim()}>{busy ? 'Searching…' : 'Search'}</button>
      </form>

      {found && found.length === 0 && <p className="muted">Nothing found for “{searched}”.</p>}
      {found && found.length > 1 && (
        <div className="at-anime">
          {found.map((a) => (
            <button key={a.id} className={`btn small ${current?.id === a.id ? 'primary' : ''}`} onClick={() => open(a)}>
              {a.title.romaji}{a.year ? ` (${a.year})` : ''}
            </button>
          ))}
        </div>
      )}

      {current && (
        <div className="at-themes">
          <div className="at-bar">
            <b>{current.title.romaji}</b>
            <span className="muted">{rows.length} OP/ED found</span>
            <span className="at-bar-r">
              <button className="btn small" onClick={() => setAll(true)}>All</button>
              <button className="btn small" onClick={() => setAll(false)}>None</button>
            </span>
          </div>
          {rows.length === 0 && <p className="muted">This anime has no openings or endings in AnimeThemes.</p>}
          <ul className="at-list">
            {rows.map((r) => {
              const dup = isDup(r)
              return (
                <li key={r.key} className={dup ? 'dup' : ''}>
                  <input
                    type="checkbox"
                    checked={r.checked && !dup && r.options.length > 0}
                    disabled={dup || r.options.length === 0}
                    onChange={(e) => patch(r.key, { checked: e.target.checked })}
                    aria-label={`Add ${r.title}`}
                  />
                  <div className="at-main">
                    <input className="at-title" value={r.title} onChange={(e) => patch(r.key, { title: e.target.value })} aria-label="Title" />
                    <small className="muted">
                      {[r.song, r.artists].filter(Boolean).join(' – ') || 'unknown song'}
                      {dup && ' · already in the table'}
                      {r.options.length === 0 && ' · no video on AnimeThemes'}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn small at-play"
                    disabled={r.options.length === 0}
                    onClick={() => toggle(r)}
                    title="Listen in the player before adding"
                  >
                    {playing(r) ? 'Stop' : 'Play'}
                  </button>
                  {r.options.length > 1 && (
                    <select
                      value={r.opt}
                      onChange={(e) => { if (playing(r)) onPreview(null); patch(r.key, { opt: Number(e.target.value) }) }}
                      aria-label="Video version"
                    >
                      {r.options.map((o, i) => <option key={o.url} value={i}>{o.label}</option>)}
                    </select>
                  )}
                </li>
              )
            })}
          </ul>
          {rows.length > 0 && (
            <button className="btn primary" onClick={addSelected} disabled={adding || chosen.length === 0}>
              {adding ? 'Adding…' : `Add ${chosen.length} selected`}
            </button>
          )}
        </div>
      )}
      {msg && <p className={msg.type === 'ok' ? 'ok' : 'error'}>{msg.text}</p>}
    </details>
  )
}
