import { useEffect, useRef, useState } from 'react'
import { SKINS } from '../skins.js'

const SOURCES = [['yt', 'YouTube'], ['v', 'VLINK'], ['a', 'ADB']]

function Switch({ label, on, onChange }) {
  return (
    <button className="acct-row acct-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <i aria-hidden="true" />
    </button>
  )
}

/* One compact "avatar + name" button. Click it for the settings, Taste match, Users (admins) and Log out. */
export default function AccountMenu({ session, name, email, columnName, isAdmin, videoSource, onVideoSource, autoNext, onAutoNext, blind, blindAvailable, onBlind, onTaste, skin, onSkin, onUsers, onLogin, onLogout }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('touchstart', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('touchstart', close)
    }
  }, [open])

  if (!session) return <button className="btn primary" onClick={onLogin}>Log in</button>

  const label = columnName || name || email?.split('@')[0] || '?'
  const initial = label.trim().charAt(0) || '?'
  const run = (fn) => () => { setOpen(false); fn() }

  return (
    <div className="acct" ref={ref}>
      <button className="acct-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={isAdmin ? `${label} (admin)` : label}>
        <span className={`avatar ${isAdmin ? 'admin' : ''}`}>{initial}</span>
        <span className="acct-name">{label}</span>
        <span className="caret">▾</span>
      </button>
      {open && (
        <div className="acct-pop">
          <div className="acct-head">
            <div className="acct-meta">
              <b>{label}</b>
              <small title={email}>{email}</small>
              {!columnName && <small>Rating column: not linked yet</small>}
            </div>
            {isAdmin && <span className="chip admin">admin</span>}
          </div>
          <div className="acct-row">
            <span>Video</span>
            <div className="seg" role="group" aria-label="Preferred video source" title="Preferred video source">
              {SOURCES.map(([k, l]) => (
                <button key={k} className={videoSource === k ? 'on' : ''} aria-pressed={videoSource === k} onClick={() => onVideoSource(k)}>{l}</button>
              ))}
            </div>
          </div>
          <div className="acct-row">
            <span className="acct-theme">Theme<small>{SKINS.find((k) => k.id === skin)?.name}</small></span>
            <div className="skin-row" role="group" aria-label="Colour theme">
              {SKINS.map((k) => (
                <button key={k.id} className={`skin-opt ${skin === k.id ? 'on' : ''}`} title={k.name} aria-label={k.name} aria-pressed={skin === k.id} onClick={() => onSkin(k.id)}>
                  <span className="skin-dots" aria-hidden="true">
                    {k.dots.map((c) => <i key={c} style={{ background: c }} />)}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <Switch label="Auto-play next song" on={autoNext} onChange={onAutoNext} />
          <Switch label={blindAvailable ? 'Blind mode' : 'Blind mode (needs a linked column)'} on={blind} onChange={onBlind} />
          <div className="acct-actions">
            <button className="btn small" onClick={run(onTaste)}>Taste match</button>
            {isAdmin && <button className="btn small" onClick={run(onUsers)}>Users</button>}
            <button className="btn small" onClick={run(onLogout)}>Log out</button>
          </div>
        </div>
      )}
    </div>
  )
}
