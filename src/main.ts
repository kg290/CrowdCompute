import './style.css'
import { $, brand, bindLights, button, icon, input, lights, problem, set } from './ui.ts'
import { models, type Model, type Scene } from './shared.ts'
import { finishes, library, sceneImage, sceneWire, selected, thumbnail } from './models.ts'

async function route() {
  const [page, code] = location.pathname.slice(1).split('/')
  if (page === 'studio') {
    const { stage } = await import('./stage.ts')
    const { model, light } = selected()
    return stage(light, model)
  }
  if (page === 'r') return (await import('./guest.ts')).guest(code.toUpperCase())
  if (page === 'screen' || page === 'watch' || page === 'result')
    return (await import('./audience.ts')).audience(page, page === 'result' ? code : code.toUpperCase())
  home()
}
route().catch(() => problem('Couldn’t load this screen. Check the connection and try again.'))

function home() {
  let { model, light } = selected()
  document.title = 'CrowdCompute · Render 3D models together'
  $('#app').innerHTML = `
    <section class="landing">
      <header class="top">${brand}
        <nav><button class="text" id="guide">How it works</button>
        <button class="btn" id="open-join">${icon('enter')}Join a room</button></nav>
      </header>
      <div class="hero">
        <div class="pitch">
          <h1>Render 3D<br>models together.</h1>
          <p>Share a link and turn everyone’s phones into one render farm. Each device renders a few tiles of the same image.</p>
          <div class="actions">
            <a href="/studio" class="btn primary large" id="create">${icon('plus')}Create a room</a>
            <a class="btn large" id="rehearse" href="/studio?solo=1">${icon('play')}Try solo</a>
          </div>
        </div>
        <figure class="exhibit">
          <div class="example" id="example">
            <img id="hero-art" src="${sceneImage(model, light)}" width="1600" height="900" fetchpriority="high" alt="${library[model].description}">
            <img id="mesh" src="${sceneWire(model)}" width="1600" height="900" fetchpriority="high" alt="">
            <div class="separator" aria-hidden="true">
              <span><svg viewBox="0 0 22 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3 3 7l4 4m8-8 4 4-4 4"/></svg></span>
            </div>
            <input id="split" type="range" min="0" max="100" value="39" aria-label="Compare wireframe and finished render">
          </div>
          <figcaption><span>${icon('mesh')}Wireframe</span><span>${icon('sphere')}Rendered</span></figcaption>
        </figure>
      </div>
      <div class="scene-strip">
        <div class="library">
          <h2>Choose a model</h2>
          <div class="model-list" role="group" aria-label="3D model">
            ${models
              .map(
                (
                  m,
                ) => `<button type="button" class="model-chip" data-model="${m}" aria-pressed="${m === model}">
              <img src="${thumbnail(m, library[m].light)}" width="96" height="54" alt=""><span>${library[m].name}</span>
            </button>`,
              )
              .join('')}
          </div>
        </div>
        <div class="material">
          <h2 id="material-title">Finish</h2>
          <div class="row">${lights(light)}<span id="finish-name"></span></div>
        </div>
      </div>
    </section>
    <dialog id="join-room" aria-labelledby="enter-title">
      <button class="text close" aria-label="Close" data-close>${icon('close')}</button>
      <h2 id="enter-title">Join a room</h2><p>Enter the six characters on the projector.</p>
      <form id="entry-form"><label for="entry">Room code</label>
        <input id="entry" autofocus autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" minlength="6" required pattern="[A-Za-z2-9]{6}" placeholder="ABC234">
        <button class="primary full" id="go">Continue ${icon('arrow')}</button>
      </form>
    </dialog>
    <dialog id="about" aria-labelledby="about-title">
      <button class="text close" aria-label="Close" data-close>${icon('close')}</button>
      <h2 id="about-title">How it works</h2>
      <div class="steps">
        <div>${icon('screen')}<section><b>Choose a model</b><p>Open a room on the presenter’s computer, choose a finish and share the QR code. For a personal test, try a 15-second solo render.</p></section></div>
        <div>${icon('cell')}<section><b>Render on your phone</b><p>Each volunteer can contribute for up to 90 seconds. Phones compute different tiles of the same scene. Anyone can just watch.</p></section></div>
        <div>${icon('layers')}<section><b>See the image take shape</b><p>The projector combines the tiles. Find your pixels, ask the host to highlight them, and save the finished image.</p></section></div>
      </div>
      <button class="primary full" data-close>Got it</button>
    </dialog>`
  button('guide').onclick = () => $<HTMLDialogElement>('#about').showModal()
  button('open-join').onclick = () => $<HTMLDialogElement>('#join-room').showModal()
  document
    .querySelectorAll<HTMLButtonElement>('[data-close]')
    .forEach((b) => (b.onclick = () => b.closest('dialog')!.close()))
  $('#entry-form').onsubmit = (e) => {
    e.preventDefault()
    location.assign('/r/' + input('entry').value.toUpperCase())
  }

  function update(m: Model, c: Scene['color']) {
    model = m
    light = c
    const link = '/studio?model=' + m + '&light=' + c
    $<HTMLAnchorElement>('#create').href = link
    $<HTMLAnchorElement>('#rehearse').href = link + '&solo=1'
    const image = $<HTMLImageElement>('#hero-art')
    image.alt = library[m].description
    image.src = sceneImage(m, c)
    $<HTMLImageElement>('#mesh').src = sceneWire(m)
    $('#example').dataset.model = m
    set('#material-title', m === 'orbit' ? 'Lighting' : 'Finish')
    set('#finish-name', m === 'orbit' ? c[0].toUpperCase() + c.slice(1) : finishes[c])
    document.querySelectorAll<HTMLButtonElement>('.model-chip').forEach((b) => {
      const on = b.dataset.model === m
      b.setAttribute('aria-pressed', String(on))
      b.querySelector('img')!.src = thumbnail(
        b.dataset.model as Model,
        on ? light : library[b.dataset.model as Model].light,
      )
    })
    document.querySelectorAll<HTMLButtonElement>('.swatch').forEach((b) => {
      const value = b.dataset.color as Scene['color']
      b.setAttribute('aria-pressed', String(value === c))
      b.title = m === 'orbit' ? value : finishes[value]
      b.setAttribute('aria-label', b.title)
    })
  }
  for (const m of models)
    $<HTMLButtonElement>('[data-model="' + m + '"]').onclick = () => update(m, library[m].light)
  bindLights((value) => update(model, value))
  update(model, light)
  const range = input('split')
  range.oninput = () => {
    $('#example').style.setProperty('--split', range.value + '%')
    range.setAttribute('aria-valuetext', range.value + '% wireframe')
  }
  range.ondblclick = () => {
    range.value = '39'
    range.dispatchEvent(new Event('input'))
  }
}
