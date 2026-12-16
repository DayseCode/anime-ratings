/* Colour themes ("skins"). Each one is a full stylesheet in public/themes/<id>.css that already
   contains its own dark + light variants (the sun / moon button still switches those).
   Only the chosen skin is ever downloaded, so the others cost nothing.
   index.html applies the saved skin before the first paint (same ids + font URLs there). */
export const SKIN_VERSION = '6' // bump when you edit a theme file, so browsers fetch the new one (and change v in index.html too)

const G = 'https://fonts.googleapis.com/css2?family='
export const SKINS = [
  { id: 'sakura', name: 'Sakura', dots: ['#100f1c', '#f478b8', '#5ce5ce'], font: null },
  { id: 'purple', name: 'Purple Dark', dots: ['#090b11', '#7886ff', '#9a6bff'], font: `${G}Inter:wght@400;500;600;700;800&display=swap` },
  { id: 'calm', name: 'Calm Bright', dots: ['#0d0a1a', '#8a68ff', '#ff7eb6'], font: `${G}Onest:wght@400;500;600;700;800&display=swap` },
  { id: 'neon', name: 'Neon Party', dots: ['#0b0920', '#ff79b6', '#62f0d2'], font: `${G}Onest:wght@400;500;600;700&family=Unbounded:wght@500;600&display=swap` },
]

export const isSkin = (id) => SKINS.some((s) => s.id === id)

const addLink = (href, id) => {
  const l = document.createElement('link')
  l.rel = 'stylesheet'
  l.href = href
  if (id) l.id = id
  document.head.appendChild(l)
  return l
}

// fonts are loaded in the background (media trick = never blocks rendering)
function loadFont(id) {
  const { font } = SKINS.find((s) => s.id === id)
  const old = document.getElementById('skin-font')
  if (font && old?.getAttribute('href') === font) return
  old?.remove()
  if (!font) return
  const f = addLink(font, 'skin-font')
  f.media = 'print'
  f.onload = () => { f.media = 'all' }
}

let pendingLink = null // a theme that is still downloading

/* Swap the theme stylesheet without a flash: the new file is added first,
   the old one is removed only after the new one has loaded. */
export function applySkin(id) {
  const root = document.documentElement
  if (!isSkin(id)) return
  pendingLink?.remove() // picked another theme before the last one arrived: forget that one
  pendingLink = null
  if (root.dataset.skin === id) return loadFont(id)
  const old = document.getElementById('skin-css')
  const link = addLink(`/themes/${id}.css?v=${SKIN_VERSION}`)
  pendingLink = link
  link.onload = () => {
    if (pendingLink !== link) return
    pendingLink = null
    old?.remove()
    link.id = 'skin-css'
    root.dataset.skin = id
  }
  link.onerror = () => link.remove() // keep the current look if the file cannot be loaded
  loadFont(id)
}
