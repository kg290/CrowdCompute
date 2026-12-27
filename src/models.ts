import { colors, models, type Model, type Scene } from './shared.ts'

type Light = Scene['color']
export const library: Record<Model, { name: string; light: Light; description: string }> = {
  teapot: {
    name: 'Ceramic teapot',
    light: 'amber',
    description: 'A round teapot with a curved handle and a glazed ceramic finish',
  },
  knot: {
    name: 'Trefoil knot',
    light: 'violet',
    description: 'A continuous sculptural loop with three interlocking turns',
  },
  orbit: {
    name: 'Chrome orbit',
    light: 'amber',
    description: 'Polished spheres reflecting two luminous digits',
  },
}
export const finishes: Record<Light, string> = { amber: 'Clay', cyan: 'Lagoon', violet: 'Violet' }
export function sceneImage(model: Model, light: Light) {
  if (model === 'orbit') return light === 'amber' ? '/studio.webp' : '/' + light + '.webp'
  return '/' + model + (light === 'amber' ? '' : '-' + light) + '.webp'
}
export const thumbnail = (model: Model, light: Light) => '/mini-' + model + '-' + light + '.webp'
export const sceneWire = (model: Model) => '/' + model + '-wire.webp'
export function selected() {
  const query = new URLSearchParams(location.search)
  const model = models.find((m) => m === query.get('model')) ?? 'teapot'
  const light = colors.find((c) => c === query.get('light')) ?? library[model].light
  return { model, light }
}
