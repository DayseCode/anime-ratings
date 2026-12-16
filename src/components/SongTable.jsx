import { memo, useRef, useState } from 'react'
import { hasLink, parseScore, scoreHue } from '../utils.js'

const ScoreCell = memo(function ScoreCell({ songId, raterId, value, editable, mine, onSave }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const cancelled = useRef(false)

  const start = () => {
    if (!editable) return
    cancelled.current = false
    setText(value == null ? '' : String(value))
    setEditing(true)
  }

  const commit = () => {
    setEditing(false)
    if (cancelled.current) return
    const parsed = parseScore(text)
    if (Number.isNaN(parsed)) return alert('Score must be a number from 1 to 10')
    if (parsed !== (value ?? null)) onSave(songId, raterId, parsed)
  }

  const cls = ['cell', 'score', mine ? 'mine' : '', editable ? 'editable' : ''].join(' ')

  if (editing) {
    return (
      <td className={cls}>
        <input
          className="score-input"
          autoFocus
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur() }
          }}
        />
      </td>
    )
  }
  return (
    <td className={cls} onClick={start} title={editable ? 'Click to edit' : undefined}>
      {value != null ? (
        <span className="pill" style={{ '--h': scoreHue(value) }}>{value.toFixed(1)}</span>
      ) : null}
    </td>
  )
})

// a missing link is a grey, inactive button, so the buttons line up in every row
const Link = ({ url, cls, children }) =>
  url ? (
    <a className={`lk ${cls}`} href={url} target="_blank" rel="noopener noreferrer">{children}</a>
  ) : (
    <span className={`lk ${cls} none`} title="No link">{children}</span>
  )

const Row = memo(function Row({ song, index, columns, raterById, myRaterId, isAdmin, blind, playing, onSave, onEdit, onPlay }) {
  const playable = hasLink(song)
  const isInsert = song.kind === 'INSERT'
  // blind mode: until I rate this song, everyone else's scores and the average stay hidden
  const hidden = blind && myRaterId != null && song.scores[myRaterId] == null
  return (
    <tr className={playing ? 'playing' : ''}>
      <td className="cell num">{index}</td>
      <td className="cell title">
        <div className="title-in">
          <span>{song.title}</span>
          {isAdmin && (
            <button className="icon-btn edit" title="Edit / delete this row" onClick={() => onEdit(song)}>✏</button>
          )}
        </div>
      </td>
      <td className="cell links">
        <div className="links-in">
          <button className="play-btn" disabled={!playable} title={playable ? 'Play here' : 'No link to play'} onClick={() => onPlay(song)}>{playing ? '♪' : '▶'}</button>
          {/* an insert has one source only, so just that one is shown */}
          {(!isInsert || song.youtube_url) && <Link url={song.youtube_url} cls="yt">YT</Link>}
          {(!isInsert || song.vlink_url || !playable) && <Link url={song.vlink_url} cls="vl">V</Link>}
          {(!isInsert || song.adb_url) && <Link url={song.adb_url} cls="ab">A</Link>}
        </div>
      </td>
      {columns.map((k) => {
        if (k === 'author') return <td key={k} className="cell txt">{song.author}</td>
        if (k === 'song') return <td key={k} className="cell txt">{song.song}</td>
        if (k === 'avg') {
          return (
            <td key={k} className="cell avg" title={hidden ? 'Rate this song to see the average' : `${song.n} score(s)`}>
              {hidden ? <span className="blind-ph">#.#</span> : song.avg != null ? song.avg.toFixed(2) : '—'}
            </td>
          )
        }
        const r = raterById[k.slice(2)]
        if (!r) return null
        const mine = myRaterId != null && r.id === myRaterId
        if (hidden && !mine) {
          return <td key={k} className="cell score"><span className="blind-ph">•</span></td>
        }
        return (
          <ScoreCell
            key={k}
            songId={song.id}
            raterId={r.id}
            value={song.scores[r.id] ?? null}
            mine={mine}
            editable={isAdmin || mine}
            onSave={onSave}
          />
        )
      })}
    </tr>
  )
})

export default function SongTable({ songs, kind, columns, raterById, myRaterId, isAdmin, blind, playingId, sort, onSort, onSave, onEdit, onPlay }) {
  const locked = (key) => blind && myRaterId != null && (key === 'avg' || (key.startsWith('r:') && key !== `r:${myRaterId}`))
  const arrow = (key) => (sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')

  return (
    <div className={`table-wrap ${kind === 'INSERT' ? 'one-link' : ''}`}>
      <table>
        <thead>
          <tr>
            <th className="num">#</th>
            <th className="title sortable" onClick={() => onSort('title')}>{kind === 'INSERT' ? 'Title' : 'Name'}{arrow('title')}</th>
            <th className="links">Links</th>
            {columns.map((k) => {
              if (k === 'author' || k === 'song') {
                return <th key={k} className="txt sortable" onClick={() => onSort(k)}>{k === 'author' ? 'Author' : 'Song'}{arrow(k)}</th>
              }
              if (k === 'avg') {
                return (
                  <th key={k} className={`avg sortable ${locked('avg') ? 'blind-off' : ''}`} onClick={() => onSort('avg')} title={locked('avg') ? 'Sorting is off in blind mode' : undefined}>
                    Avg{arrow('avg')}
                  </th>
                )
              }
              const r = raterById[k.slice(2)]
              if (!r) return null
              return (
                <th
                  key={k}
                  className={`score sortable ${myRaterId != null && r.id === myRaterId ? 'mine' : ''} ${locked(k) ? 'blind-off' : ''}`}
                  onClick={() => onSort(k)}
                  title={locked(k) ? 'Sorting is off in blind mode' : `Sort by ${r.name}`}
                >
                  {r.name}{arrow(k)}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {songs.map((s, i) => (
            <Row
              key={s.id}
              song={s}
              index={i + 1}
              columns={columns}
              raterById={raterById}
              myRaterId={myRaterId}
              isAdmin={isAdmin}
              blind={blind}
              playing={s.id === playingId}
              onSave={onSave}
              onEdit={onEdit}
              onPlay={onPlay}
            />
          ))}
          {songs.length === 0 && (
            <tr><td className="cell empty" colSpan={20}>Nothing here.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
